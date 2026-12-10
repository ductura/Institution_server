// The cloud-drive port against the fake provider (test-support/cloud-drive-fake):
// consent URLs with PKCE and the narrow scopes, the code exchange, the version
// lists of Graph and Drive, the reading of one version (Graph's redirect
// without the token, Drive's DOCX export) and the closed refusals. All invented.
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  createFakeCloudProvider,
  FAKE_ACCESS_TOKEN,
  FAKE_CODE,
  FAKE_SECRETS,
  fakeDocx,
} from "../../../test-support/cloud-drive-fake/index.ts";

import {
  cloudDriveConfigOf,
  createCloudDrive,
  DEFAULT_MICROSOFT_TENANT,
  fileRefParts,
  GOOGLE_SCOPE,
  MICROSOFT_SCOPE,
  scopeWithin,
  wholeMinuteOf,
} from "./index.ts";

// Microsoft is off in the environment's configuration until the owner decides
// (config.ts, APPROVED_PROVIDERS); the port itself stays tested for it.
const CONFIG = {
  microsoft: {
    clientId: "izmisljeni-ms-klijent",
    clientSecret: FAKE_SECRETS.microsoft,
    tenant: DEFAULT_MICROSOFT_TENANT,
  },
  google: cloudDriveConfigOf({
    ["CLOUD_IMPORT_GOOGLE_CLIENT_ID"]: "izmisljeni-google-klijent",
    ["CLOUD_IMPORT_GOOGLE_CLIENT_SECRET"]: FAKE_SECRETS.google,
  }).google,
};
const MS_SHARED = "b!izmisljeniDisk:01DIJELJENA";
const MS_FILE = "b!izmisljeniDisk:01IZMISLJENA";
const DOC = fakeDocx("Izmisljeni odlomak iz oblaka.");
const files = {
  microsoft: {
    [MS_FILE]: {
      versions: [
        { id: "2.0", time: "2026-11-20T10:15:42Z", size: DOC.byteLength, bytes: DOC },
        { id: "1.0", time: "2026-11-19T08:00:00Z", size: 10, bytes: DOC },
      ],
    },
    [MS_SHARED]: {
      versions: [
        { id: "3.0", time: "2026-11-22T08:00:00Z", bytes: DOC, byCoauthor: true },
        { id: "2.0", time: "2026-11-21T08:00:00Z", bytes: DOC },
      ],
    },
  },
  google: {
    izmisljenaDatoteka: {
      mimeType: "application/vnd.google-apps.document",
      versions: [
        { id: "r1", time: "2026-11-18T09:00:59.999Z", bytes: DOC },
        { id: "r2", time: "2026-11-21T12:30:10.000Z", size: 77, bytes: DOC },
      ],
    },
    izmisljeniDocx: {
      versions: [
        { id: "b1", time: "2026-11-10T08:00:00Z", bytes: DOC },
        { id: "b2", time: "2026-11-11T08:00:00Z", bytes: DOC, keepForever: true },
        { id: "b3", time: "2026-11-12T08:00:00Z", bytes: DOC },
      ],
    },
    izmisljenaDijeljena: {
      mimeType: "application/vnd.google-apps.document",
      versions: [
        { id: "s1", time: "2026-11-18T09:00:00Z", bytes: DOC },
        { id: "s2", time: "2026-11-19T09:00:00Z", bytes: DOC, byCoauthor: true },
      ],
    },
    izmisljenaTablica: {
      mimeType: "application/vnd.google-apps.spreadsheet",
      versions: [{ id: "t1", time: "2026-11-18T09:00:00Z", bytes: DOC }],
    },
  },
};
const REDIRECT = "https://ductura.example.invalid/api/v1/cloud-imports/microsoft/callback";

describe("consent and exchange", () => {
  it("asks for the narrow read scope with PKCE S256 and no offline access", () => {
    const drive = createCloudDrive(CONFIG, createFakeCloudProvider().fetch);
    const ms = new URL(
      drive.authorizationUrl("microsoft", {
        state: "s1",
        codeVerifier: "v".repeat(43),
        redirectUri: REDIRECT,
      }),
    );
    expect(ms.origin + ms.pathname).toBe(
      "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize",
    );
    expect(ms.searchParams.get("scope")).toBe(MICROSOFT_SCOPE);
    expect(ms.searchParams.get("scope")).not.toMatch(/offline_access|Write/u);
    expect(ms.searchParams.get("code_challenge_method")).toBe("S256");
    expect(ms.searchParams.get("code_challenge")).toBe(
      createHash("sha256").update("v".repeat(43)).digest("base64url"),
    );
    expect(ms.searchParams.get("state")).toBe("s1");
    const google = new URL(
      drive.authorizationUrl("google", {
        state: "s2",
        codeVerifier: "w".repeat(43),
        redirectUri: REDIRECT,
      }),
    );
    expect(google.searchParams.get("scope")).toBe(GOOGLE_SCOPE);
    expect(google.searchParams.get("access_type")).toBe("online");
    expect(google.toString()).not.toContain(FAKE_SECRETS.google);
  });

  it("exchanges the code with the verifier and refuses a bad code", async () => {
    const fake = createFakeCloudProvider();
    const drive = createCloudDrive(CONFIG, fake.fetch);
    const input = { code: FAKE_CODE, codeVerifier: "v".repeat(43), redirectUri: REDIRECT };
    expect(await drive.exchangeCode("google", input)).toEqual({
      ok: true,
      accessToken: FAKE_ACCESS_TOKEN,
      expiresInSeconds: 3600,
    });
    expect(fake.verifiers).toEqual(["v".repeat(43)]);
    expect(await drive.exchangeCode("microsoft", { ...input, code: "drugi" })).toEqual({
      ok: false,
    });
  });

  it("refuses and revokes a grant wider than the asked scope (PROC-DRIVE-SRV)", async () => {
    const input = { code: FAKE_CODE, codeVerifier: "v".repeat(43), redirectUri: REDIRECT };
    for (const grantedScope of [
      `${GOOGLE_SCOPE} https://www.googleapis.com/auth/drive.readonly`,
      "https://www.googleapis.com/auth/drive",
      `${GOOGLE_SCOPE} https://www.googleapis.com/auth/gmail.readonly`,
      "",
      null,
    ]) {
      const fake = createFakeCloudProvider({ grantedScope });
      const drive = createCloudDrive(CONFIG, fake.fetch);
      expect(await drive.exchangeCode("google", input), String(grantedScope)).toEqual({
        ok: false,
      });
      expect(fake.revoked, String(grantedScope)).toEqual([FAKE_ACCESS_TOKEN]);
    }
    const wide = createFakeCloudProvider({ grantedScope: `${MICROSOFT_SCOPE} Mail.Read` });
    expect(await createCloudDrive(CONFIG, wide.fetch).exchangeCode("microsoft", input)).toEqual({
      ok: false,
    });
  });

  it("accepts the asked scope, and Microsoft's OpenID additions", async () => {
    const input = { code: FAKE_CODE, codeVerifier: "v".repeat(43), redirectUri: REDIRECT };
    const fake = createFakeCloudProvider({ grantedScope: `openid profile ${MICROSOFT_SCOPE}` });
    expect(
      await createCloudDrive(CONFIG, fake.fetch).exchangeCode("microsoft", input),
    ).toMatchObject({
      ok: true,
    });
    expect(scopeWithin("google", GOOGLE_SCOPE)).toBe(true);
    expect(scopeWithin("google", ` ${GOOGLE_SCOPE}  `)).toBe(true);
    expect(scopeWithin("google", 42)).toBe(false);
    expect(scopeWithin("microsoft", GOOGLE_SCOPE)).toBe(false);
  });

  it("is off without a client and throws rather than build a consent page", () => {
    const drive = createCloudDrive(cloudDriveConfigOf({}), createFakeCloudProvider().fetch);
    expect(drive.enabled("microsoft")).toBe(false);
    expect(drive.enabled("google")).toBe(false);
    expect(() =>
      drive.authorizationUrl("google", { state: "s", codeVerifier: "v", redirectUri: REDIRECT }),
    ).toThrow();
  });

  it("turns a transport failure into a refusal, never a throw", async () => {
    const drive = createCloudDrive(CONFIG, () => Promise.reject(new Error("mreza")));
    expect(
      await drive.exchangeCode("google", {
        code: FAKE_CODE,
        codeVerifier: "v",
        redirectUri: REDIRECT,
      }),
    ).toEqual({ ok: false });
    expect(await drive.listVersions("google", FAKE_ACCESS_TOKEN, "izmisljenaDatoteka")).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("versions", () => {
  const drive = () => createCloudDrive(CONFIG, createFakeCloudProvider({ files }).fetch);

  it("lists Graph versions newest first, cut to the whole minute", async () => {
    expect(await drive().listVersions("microsoft", FAKE_ACCESS_TOKEN, MS_FILE)).toEqual({
      ok: true,
      value: [
        { versionId: "2.0", savedAt: "2026-11-20T10:15:00.000Z", byteLength: DOC.byteLength },
        { versionId: "1.0", savedAt: "2026-11-19T08:00:00.000Z", byteLength: 10 },
      ],
    });
  });

  it("lists Drive revisions newest first (Drive gives the oldest first)", async () => {
    expect(await drive().listVersions("google", FAKE_ACCESS_TOKEN, "izmisljenaDatoteka")).toEqual({
      ok: true,
      value: [
        { versionId: "r2", savedAt: "2026-11-21T12:30:00.000Z", byteLength: 77 },
        { versionId: "r1", savedAt: "2026-11-18T09:00:00.000Z", byteLength: null },
      ],
    });
  });

  it("reads every page of Drive revisions and keeps the newest 200, the head among them", async () => {
    // 1205 invented revisions, oldest first, over two pages of 1000 (Drive's largest page).
    const many = Array.from({ length: 1205 }, (_, i) => ({
      id: `p${String(i + 1).padStart(4, "0")}`,
      time: new Date(Date.UTC(2026, 9, 1) + i * 60_000).toISOString(),
      bytes: DOC,
    }));
    const fake = createFakeCloudProvider({
      files: {
        google: {
          izmisljenaDuga: { mimeType: "application/vnd.google-apps.document", versions: many },
          izmisljeniDugiDocx: { versions: many.map((v, i) => ({ ...v, keepForever: i < 3 })) },
        },
      },
    });
    const listed = await createCloudDrive(CONFIG, fake.fetch).listVersions(
      "google",
      FAKE_ACCESS_TOKEN,
      "izmisljenaDuga",
    );
    const ids = listed.ok ? listed.value.map((v) => v.versionId) : [];
    expect(ids).toHaveLength(200);
    expect(ids[0]).toBe("p1205");
    expect(ids.at(-1)).toBe("p1006");
    const pages = fake.calls.filter((c) => new URL(c.url).pathname.endsWith("/revisions"));
    expect(pages.map((c) => new URL(c.url).searchParams.get("pageToken"))).toEqual([null, "1000"]);
    // A DOCX's head is on the last page: it is offered with the kept-forever ones.
    const blob = await createCloudDrive(CONFIG, fake.fetch).listVersions(
      "google",
      FAKE_ACCESS_TOKEN,
      "izmisljeniDugiDocx",
    );
    expect(blob.ok && blob.value.map((v) => v.versionId)).toEqual([
      "p1205",
      "p0003",
      "p0002",
      "p0001",
    ]);
  });

  it("orders two versions saved in the same minute by the provider's full time, newest first", async () => {
    // Listed oldest first, both in 10:15: the later second must come first.
    const sameMinute = [
      { id: "m1", time: "2026-11-20T10:15:01Z", bytes: DOC },
      { id: "m2", time: "2026-11-20T10:15:59Z", bytes: DOC },
    ];
    const fake = createFakeCloudProvider({
      files: {
        google: {
          izmisljenaIstaMinuta: {
            mimeType: "application/vnd.google-apps.document",
            versions: sameMinute,
          },
        },
        microsoft: { [MS_FILE]: { versions: sameMinute } },
      },
    });
    const port = createCloudDrive(CONFIG, fake.fetch);
    const expected = {
      ok: true,
      value: [
        { versionId: "m2", savedAt: "2026-11-20T10:15:00.000Z", byteLength: null },
        { versionId: "m1", savedAt: "2026-11-20T10:15:00.000Z", byteLength: null },
      ],
    };
    expect(await port.listVersions("google", FAKE_ACCESS_TOKEN, "izmisljenaIstaMinuta")).toEqual(
      expected,
    );
    expect(await port.listVersions("microsoft", FAKE_ACCESS_TOKEN, MS_FILE)).toEqual(expected);
  });

  it("cuts to the newest 200 by full time, so the limit never leaves out the newer of one minute", async () => {
    // 201 invented revisions, oldest first, all within 10:15 (250 ms apart).
    const crowded = Array.from({ length: 201 }, (_, i) => ({
      id: `q${String(i + 1).padStart(3, "0")}`,
      time: new Date(Date.UTC(2026, 10, 20, 10, 15) + i * 250).toISOString(),
      bytes: DOC,
    }));
    const fake = createFakeCloudProvider({
      files: {
        google: {
          izmisljenaGusta: { mimeType: "application/vnd.google-apps.document", versions: crowded },
        },
      },
    });
    const listed = await createCloudDrive(CONFIG, fake.fetch).listVersions(
      "google",
      FAKE_ACCESS_TOKEN,
      "izmisljenaGusta",
    );
    const ids = listed.ok ? listed.value.map((v) => v.versionId) : [];
    expect(ids).toHaveLength(200);
    expect(ids[0]).toBe("q201");
    expect(ids.at(-1)).toBe("q002");
    expect(ids).not.toContain("q001");
    expect(listed.ok && listed.value.every((v) => v.savedAt === "2026-11-20T10:15:00.000Z")).toBe(
      true,
    );
  });

  it("refuses a Drive revision list that never ends rather than offer only the oldest", async () => {
    const endless = Array.from({ length: 20_001 }, (_, i) => ({
      id: `e${i}`,
      time: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
      bytes: DOC,
    }));
    const fake = createFakeCloudProvider({
      files: {
        google: {
          izmisljenaBeskrajna: {
            mimeType: "application/vnd.google-apps.document",
            versions: endless,
          },
        },
      },
    });
    expect(
      await createCloudDrive(CONFIG, fake.fetch).listVersions(
        "google",
        FAKE_ACCESS_TOKEN,
        "izmisljenaBeskrajna",
      ),
    ).toEqual({ ok: false, reason: "unavailable" });
  });

  it("offers a Drive blob revision only when Drive lets it be read: kept forever or the head", async () => {
    const listed = await drive().listVersions("google", FAKE_ACCESS_TOKEN, "izmisljeniDocx");
    expect(listed.ok && listed.value.map((v) => v.versionId)).toEqual(["b3", "b2"]);
    const read = (id: string) =>
      drive().readVersion("google", FAKE_ACCESS_TOKEN, "izmisljeniDocx", id, 1 << 20);
    expect(await read("b2")).toMatchObject({ ok: true, value: { bytes: DOC } });
    expect(await read("b3")).toMatchObject({ ok: true, value: { bytes: DOC } });
    expect(await read("b1")).toEqual({ ok: false, reason: "invalid" });
    expect(await drive().listVersions("google", FAKE_ACCESS_TOKEN, "izmisljenaTablica")).toEqual({
      ok: true,
      value: [],
    });
  });

  it("offers and reads only the connected account's own versions, never a co-author's (D-198 t. 5)", async () => {
    const graph = await drive().listVersions("microsoft", FAKE_ACCESS_TOKEN, MS_SHARED);
    expect(graph.ok && graph.value.map((v) => v.versionId)).toEqual(["2.0"]);
    const google = await drive().listVersions("google", FAKE_ACCESS_TOKEN, "izmisljenaDijeljena");
    expect(google.ok && google.value.map((v) => v.versionId)).toEqual(["s1"]);
    const read = (provider: "microsoft" | "google", ref: string, id: string) =>
      drive().readVersion(provider, FAKE_ACCESS_TOKEN, ref, id, 1 << 20);
    expect(await read("microsoft", MS_SHARED, "3.0")).toEqual({ ok: false, reason: "not_found" });
    expect(await read("google", "izmisljenaDijeljena", "s2")).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await read("microsoft", MS_SHARED, "2.0")).toMatchObject({ ok: true });
    expect(await read("google", "izmisljenaDijeljena", "s1")).toMatchObject({ ok: true });
  });

  it("refuses the head's bytes when the file was saved again during the download", async () => {
    const google = { izmisljeniDocx: structuredClone(files.google.izmisljeniDocx) };
    const fake = createFakeCloudProvider({ files: { google } });
    const newer = fakeDocx("Novija verzija spremljena usred preuzimanja.");
    const racing: typeof fake.fetch = async (url, init) => {
      const at = new URL(url);
      if (at.pathname.endsWith("/files/izmisljeniDocx") && at.searchParams.get("alt") === "media") {
        google.izmisljeniDocx.versions.push({
          id: "b4",
          time: "2026-11-13T08:00:00Z",
          bytes: newer,
        });
      }
      return fake.fetch(url, init);
    };
    const read = await createCloudDrive(CONFIG, racing).readVersion(
      "google",
      FAKE_ACCESS_TOKEN,
      "izmisljeniDocx",
      "b3",
      1 << 20,
    );
    expect(read).toEqual({ ok: false, reason: "invalid" });
    const heads = fake.calls.filter((call) => call.url.includes("fields=headRevisionId"));
    expect(heads).toHaveLength(2);
  });

  it("reads a Graph version through the redirect without sending the token along", async () => {
    const fake = createFakeCloudProvider({ files });
    const read = await createCloudDrive(CONFIG, fake.fetch).readVersion(
      "microsoft",
      FAKE_ACCESS_TOKEN,
      MS_FILE,
      "2.0",
      1024 * 1024,
    );
    expect(read).toEqual({ ok: true, value: { bytes: DOC, savedAt: "2026-11-20T10:15:00.000Z" } });
    const download = fake.calls.at(-1)!;
    expect(new URL(download.url).hostname).toBe("izmisljeno.sharepoint.com");
    expect(new Headers(download.init.headers).has("authorization")).toBe(false);
  });

  it("reads a Google document as its DOCX export of that revision", async () => {
    const fake = createFakeCloudProvider({ files });
    const read = await createCloudDrive(CONFIG, fake.fetch).readVersion(
      "google",
      FAKE_ACCESS_TOKEN,
      "izmisljenaDatoteka",
      "r1",
      1024 * 1024,
    );
    expect(read).toEqual({ ok: true, value: { bytes: DOC, savedAt: "2026-11-18T09:00:00.000Z" } });
    expect(new URL(fake.calls.at(-1)!.url).hostname).toBe("docs.google.com");
  });

  it("refuses a Google type without DOCX, a version above the limit and a redirect elsewhere", async () => {
    expect(
      await drive().readVersion("google", FAKE_ACCESS_TOKEN, "izmisljenaTablica", "t1", 1 << 20),
    ).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await drive().readVersion("microsoft", FAKE_ACCESS_TOKEN, MS_FILE, "2.0", 16)).toEqual({
      ok: false,
      reason: "too_large",
    });
    const elsewhere = createCloudDrive(CONFIG, async (url) =>
      url.includes("/content")
        ? new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest" },
          })
        : new Response(JSON.stringify({ lastModifiedDateTime: "2026-11-20T10:15:00Z" }), {
            status: 200,
          }),
    );
    expect(
      await elsewhere.readVersion("microsoft", FAKE_ACCESS_TOKEN, MS_FILE, "2.0", 1 << 20),
    ).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });

  it("closes refusals: wrong form, unknown file, refused token", async () => {
    expect(await drive().listVersions("microsoft", FAKE_ACCESS_TOKEN, "bezDvotocke")).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await drive().listVersions("google", FAKE_ACCESS_TOKEN, "a:b")).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await drive().listVersions("google", FAKE_ACCESS_TOKEN, "tudaDatoteka")).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await drive().listVersions("google", "drugi-token", "izmisljenaDatoteka")).toEqual({
      ok: false,
      reason: "not_connected",
    });
  });

  it("revokes only where the provider offers it", async () => {
    const fake = createFakeCloudProvider();
    const drive = createCloudDrive(CONFIG, fake.fetch);
    await drive.revoke("microsoft", FAKE_ACCESS_TOKEN);
    await drive.revoke("google", FAKE_ACCESS_TOKEN);
    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
    expect(fake.calls).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("cuts a time to the whole UTC minute and refuses what is not a time", () => {
    expect(wholeMinuteOf("2026-11-20T10:15:59.999+01:00")).toBe("2026-11-20T09:15:00.000Z");
    expect(wholeMinuteOf("nije vrijeme")).toBeNull();
    expect(wholeMinuteOf(42)).toBeNull();
  });

  it("reads a file reference by the provider's form", () => {
    expect(fileRefParts("microsoft", "b!d:01i")).toEqual({ driveId: "b!d", itemId: "01i" });
    expect(fileRefParts("google", "abc_-1")).toEqual({ fileId: "abc_-1" });
    expect(fileRefParts("google", "../x")).toBeNull();
    expect(fileRefParts("microsoft", "a:b:c")).toBeNull();
  });
});
