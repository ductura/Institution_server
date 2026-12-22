// The cloud-import routes (F4-PM2-R21-SRV, M8.11) on a real server, with the
// real reader and manifest, a scripted database transaction and the fake
// provider of test-support/cloud-drive-fake: the whole path from consent to a
// preview marked cloud-version, the order of the checks, the session binding
// of state and token, and the closed refusals. All values are invented.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFakeCloudProvider,
  FAKE_ACCESS_TOKEN,
  FAKE_CODE,
  FAKE_SECRETS,
  fakeDocx,
} from "../../../test-support/cloud-drive-fake/index.ts";
import { createImports, type ActorTransaction, type WithActor } from "../../database/index.ts";
import {
  cloudDriveConfigOf,
  createCloudDrive,
  DEFAULT_MICROSOFT_TENANT,
  institutionImportSourcesOf,
  type CloudDriveConfig,
} from "../../external/cloud-drive/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import {
  createCloudImportRoutes,
  createCloudImportRoutesFor,
  createCloudSessionStore,
  localReturnPath,
} from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const OTHER = "B".repeat(43);
/** A session of an institution that has not turned any source on (the default). */
const OFF = "D".repeat(43);
/** A session that has ended (logout): the cookie still has the token's form. */
const ENDED = "C".repeat(43);
const actors = {
  currentActor: async (token: string) =>
    token === ENDED
      ? { userId: null, institutionId: null }
      : { userId: `izmisljeni-${token[0]}`, institutionId: "izmisljena-ustanova" },
  currentActorWithInstitution: async (token: string) => ({
    ...(await actors.currentActor(token)),
    institutionSlug: token === OFF ? "izmisljena-ustanova-b" : "izmisljena-ustanova",
  }),
};
/** The institution of TOKEN turned both sources on; the one of OFF has no setting. */
const sources = institutionImportSourcesOf(
  new Map([["izmisljena-ustanova", { google: true, microsoft: true }]]),
);
const AT = new Date("2026-11-21T09:00:00.000Z");
const MS_FILE = "b!izmisljeniDisk:01IZMISLJENA";
const DOC = fakeDocx("Izmisljeni odlomak iz oblaka.");
const ENV = {
  ["CLOUD_IMPORT_MICROSOFT_CLIENT_ID"]: "izmisljeni-ms-klijent",
  ["CLOUD_IMPORT_MICROSOFT_CLIENT_SECRET"]: FAKE_SECRETS.microsoft,
  ["CLOUD_IMPORT_GOOGLE_CLIENT_ID"]: "izmisljeni-google-klijent",
  ["CLOUD_IMPORT_GOOGLE_CLIENT_SECRET"]: FAKE_SECRETS.google,
};
const MS_SHARED = "b!izmisljeniDisk:01DIJELJENA";
/**
 * The environment's configuration, with Microsoft turned on from its variables
 * as the owner's approval would (config.ts keeps it off until then), so the
 * routes stay tested for both providers.
 */
const configOf = (env: Record<string, string>): CloudDriveConfig => ({
  ...cloudDriveConfigOf(env),
  microsoft:
    env.CLOUD_IMPORT_MICROSOFT_CLIENT_ID === undefined ||
    env.CLOUD_IMPORT_MICROSOFT_CLIENT_SECRET === undefined
      ? null
      : {
          clientId: env.CLOUD_IMPORT_MICROSOFT_CLIENT_ID,
          clientSecret: env.CLOUD_IMPORT_MICROSOFT_CLIENT_SECRET,
          tenant: DEFAULT_MICROSOFT_TENANT,
        },
});
const files = {
  microsoft: {
    [MS_SHARED]: {
      versions: [
        { id: "5.0", time: "2026-11-22T08:00:00Z", bytes: DOC, byCoauthor: true },
        { id: "4.0", time: "2026-11-21T08:00:00Z", bytes: DOC },
      ],
    },
    [MS_FILE]: {
      versions: [
        { id: "2.0", time: "2026-11-20T10:15:42Z", size: DOC.byteLength, bytes: DOC },
        { id: "1.0", time: "2026-11-19T08:00:00Z", bytes: fakeDocx("Starija verzija.") },
        { id: "0.1", time: "2026-11-18T08:00:00Z", bytes: new TextEncoder().encode("nije docx") },
      ],
    },
  },
};

const query = vi.fn<ActorTransaction["query"]>();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
const rows = (list: Record<string, unknown>[]) => ({ rows: list, rowCount: list.length });
let server: Running;
let fake: ReturnType<typeof createFakeCloudProvider>;
let secrets: number;

async function start(env: Record<string, string> = ENV, appOrigin: string | null = ORIGIN) {
  fake = createFakeCloudProvider({ files });
  secrets = 0;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createCloudImportRoutes({
      imports: createImports(withActor),
      actors,
      sources,
      drive: createCloudDrive(configOf(env), fake.fetch),
      store: createCloudSessionStore(),
      appOrigin,
      secret: () => `izmisljena-tajna-${String(++secrets).padStart(4, "0")}`,
    }),
  });
}

beforeEach(async () => {
  query.mockReset();
  await start();
});
afterEach(() => server.close());

const url = (path: string) => `http://127.0.0.1:${server.port}/api/v1${path}`;
const work = (provider = "microsoft", id = "izmisljeni-rad") =>
  `/works/${id}/cloud-imports/${provider}`;
const cookieOf = (token: string) => ({ cookie: `__Host-ductus_session=${token}` });
const post = (path: string, body: unknown, token = TOKEN) =>
  fetch(url(path), {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...cookieOf(token) },
    body: JSON.stringify(body),
  });
const get = (path: string, token = TOKEN) =>
  fetch(url(path), { headers: cookieOf(token), redirect: "manual" });
const allowed = () => query.mockResolvedValueOnce(rows([{ outcome: "allowed" }]));

/** Consent and callback; gives the state the server made and the callback's answer. */
async function connect(provider = "microsoft", token = TOKEN, callbackToken = token) {
  allowed();
  const started = await post(
    `${work(provider)}/connect`,
    { returnPath: "/rad/izmisljeni-rad?tab=uvoz" },
    token,
  );
  expect(started.status).toBe(200);
  const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
  const state = new URL(authorizationUrl).searchParams.get("state") ?? "";
  const back = await get(
    `/cloud-imports/${provider}/callback?code=${FAKE_CODE}&state=${state}&session_state=x`,
    callbackToken,
  );
  return { authorizationUrl, state, back };
}

it("goes from consent to a preview of a saved OneDrive version marked cloud-version", async () => {
  const { authorizationUrl, back } = await connect();
  const consent = new URL(authorizationUrl);
  expect(consent.searchParams.get("redirect_uri")).toBe(
    `${ORIGIN}/api/v1/cloud-imports/microsoft/callback`,
  );
  expect(back.status).toBe(303);
  expect(back.headers.get("location")).toBe("/rad/izmisljeni-rad?tab=uvoz&cloudImport=connected");
  expect(back.headers.get("referrer-policy")).toBe("no-referrer");
  // The token never reaches the browser.
  expect(back.headers.get("set-cookie")).toBeNull();
  expect(await back.text()).not.toContain(FAKE_ACCESS_TOKEN);
  // PKCE: the verifier sent to the token endpoint answers the challenge in the consent URL.
  const { createHash } = await import("node:crypto");
  expect(createHash("sha256").update(fake.verifiers[0]!).digest("base64url")).toBe(
    consent.searchParams.get("code_challenge"),
  );

  allowed();
  const listed = await get(`${work()}/versions?fileRef=${encodeURIComponent(MS_FILE)}`);
  expect(listed.status).toBe(200);
  expect(await listed.json()).toEqual({
    provider: "microsoft",
    fileRef: MS_FILE,
    versions: [
      { versionId: "2.0", savedAt: "2026-11-20T10:15:00.000Z", byteLength: DOC.byteLength },
      { versionId: "1.0", savedAt: "2026-11-19T08:00:00.000Z", byteLength: null },
      { versionId: "0.1", savedAt: "2026-11-18T08:00:00.000Z", byteLength: null },
    ],
    complete: false,
  });

  allowed();
  query.mockResolvedValueOnce(rows([{ outcome: "prepared", baseRevision: "4", preparedAt: AT }]));
  const read = await post(`${work()}/versions`, { fileRef: MS_FILE, versionId: "2.0" });
  expect(read.status).toBe(201);
  const preview = (await read.json()) as Record<string, unknown>;
  expect(preview).toMatchObject({
    source: "import",
    evidenceKind: "imported",
    importKind: "cloud-version",
    fileFormat: "docx",
    fileName: null,
    savedAt: "2026-11-20T10:15:00.000Z",
    rawByteLength: DOC.byteLength,
    baseRevision: 4,
    expiresAt: "2026-11-21T10:00:00.000Z",
    content: { nodes: [{ children: [{ text: "Izmisljeni odlomak iz oblaka." }] }] },
  });
  const [, , manifestText, hash, fileName] = query.mock.calls.at(-1)![1]!;
  expect(JSON.parse(String(manifestText))).toMatchObject({
    importKind: "cloud-version",
    fileFormat: "docx",
    savedAt: "2026-11-20T10:15:00.000Z",
  });
  expect(hash).toBe(preview.manifestSha256);
  expect(fileName).toBeNull();
});

it("ARH-S9b: the same request key prepares the same import of a cloud version again", async () => {
  const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
  await connect();
  const send = async (requestKey?: string) => {
    allowed();
    query.mockResolvedValueOnce(rows([{ outcome: "prepared", baseRevision: "4", preparedAt: AT }]));
    const read = await post(`${work()}/versions`, {
      fileRef: MS_FILE,
      versionId: "2.0",
      requestKey,
    });
    expect(read.status).toBe(201);
    const [sql, values] = query.mock.calls.at(-1)!;
    return { body: (await read.json()) as { importId: string }, sql: String(sql), values };
  };
  const first = await send(KEY);
  expect(first.sql).toContain("collaboration.prepare_import_once($1");
  expect(await send(KEY.toLowerCase())).toEqual(first);
  const other = await send("0f0f0f0f-0000-4000-8000-0000000000ac");
  expect(other.body.importId).not.toBe(first.body.importId);
  const plain = await send();
  expect(plain.sql).toContain("collaboration.prepare_import($1");
  expect(plain.body.importId).not.toBe(first.body.importId);
});

it("ARH-S9b: another version under a used key is 422, a malformed key asks no one", async () => {
  await connect();
  const body = { fileRef: MS_FILE, versionId: "2.0" };
  allowed();
  query.mockRejectedValueOnce(Object.assign(new Error("izmisljeno"), { code: "ZD422" }));
  const requestKey = "0f0f0f0f-0000-4000-8000-0000000000ab";
  expect((await post(`${work()}/versions`, { ...body, requestKey })).status).toBe(422);
  query.mockClear();
  expect((await post(`${work()}/versions`, { ...body, requestKey: "nije-uuid" })).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

describe("feature off", () => {
  it.each([
    ["no client", {}, ORIGIN],
    ["no APP_ORIGIN", ENV, null],
  ] as const)(
    "answers 503 cloud_import_disabled with %s, after the gate and before the provider",
    async (_n, env, origin) => {
      await server.close();
      await start(env, origin);
      const providers = await get("/cloud-imports/providers");
      expect(await providers.json()).toEqual({
        providers: [
          { provider: "microsoft", enabled: false, connected: false },
          { provider: "google", enabled: false, connected: false },
        ],
      });
      allowed();
      const started = await post(`${work()}/connect`, { returnPath: "/" });
      expect(started.status).toBe(503);
      expect(await started.json()).toMatchObject({ error: "cloud_import_disabled" });
      allowed();
      const listed = await get(`${work("google")}/versions?fileRef=izmisljena`);
      expect(await listed.json()).toMatchObject({ error: "cloud_import_disabled" });
      allowed();
      const read = await post(`${work("google")}/versions`, {
        fileRef: "izmisljena",
        versionId: "r1",
      });
      expect(read.status).toBe(503);
      expect(query).toHaveBeenCalledTimes(3);
      expect(fake.calls).toEqual([]);
    },
  );

  it("turns on one provider without the other", async () => {
    await server.close();
    await start({
      ["CLOUD_IMPORT_GOOGLE_CLIENT_ID"]: ENV.CLOUD_IMPORT_GOOGLE_CLIENT_ID,
      ["CLOUD_IMPORT_GOOGLE_CLIENT_SECRET"]: ENV.CLOUD_IMPORT_GOOGLE_CLIENT_SECRET,
    });
    const providers = (await (await get("/cloud-imports/providers")).json()) as {
      providers: { enabled: boolean }[];
    };
    expect(providers.providers.map((p) => p.enabled)).toEqual([false, true]);
  });

  it("keeps Microsoft off in the application's wiring even with its variables (D-198 t. 5)", async () => {
    await server.close();
    fake = createFakeCloudProvider({ files });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createCloudImportRoutesFor({ withActor }, ENV, {
        fetch: fake.fetch,
        appOrigin: ORIGIN,
        sources,
      }),
    });
    // The live-session check, then the institution of the same session.
    query.mockResolvedValueOnce(
      rows([{ ["user_id"]: "izmisljeni-A", ["institution_id"]: "izmisljena-ustanova" }]),
    );
    query.mockResolvedValueOnce(
      rows([
        {
          ["user_id"]: "izmisljeni-A",
          ["institution_id"]: "izmisljena-ustanova",
          ["institution_slug"]: "izmisljena-ustanova",
        },
      ]),
    );
    const providers = (await (await get("/cloud-imports/providers")).json()) as {
      providers: { provider: string; enabled: boolean }[];
    };
    expect(providers.providers).toEqual([
      expect.objectContaining({ provider: "microsoft", enabled: false }),
      expect.objectContaining({ provider: "google", enabled: true }),
    ]);
    query.mockReset();
    allowed();
    const started = await post(`${work("microsoft")}/connect`, { returnPath: "/" });
    expect(started.status).toBe(503);
    expect(await started.json()).toMatchObject({ error: "cloud_import_disabled" });
    expect(fake.calls).toEqual([]);
  });
});

describe("refusals", () => {
  it("needs a session for every route", async () => {
    const plain = (path: string, method = "GET") =>
      fetch(url(path), {
        method,
        redirect: "manual",
        headers: method === "POST" ? { origin: ORIGIN, "content-type": "application/json" } : {},
        ...(method === "POST" ? { body: "{}" } : {}),
      });
    expect((await plain("/cloud-imports/providers")).status).toBe(401);
    expect((await plain(`${work()}/connect`, "POST")).status).toBe(401);
    expect((await plain(`${work()}/versions?fileRef=a:b`)).status).toBe(401);
    expect((await plain(`${work()}/versions`, "POST")).status).toBe(401);
    expect((await plain("/cloud-imports/google/disconnect", "POST")).status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it("is 401 for an ended session on the routes without a work, and the callback fails", async () => {
    expect((await get("/cloud-imports/providers", ENDED)).status).toBe(401);
    const gone = await fetch(url("/cloud-imports/google/disconnect"), {
      method: "POST",
      headers: { origin: ORIGIN, ...cookieOf(ENDED) },
    });
    expect(gone.status).toBe(401);
    const { back } = await connect("microsoft", TOKEN, ENDED);
    expect(back.headers.get("location")).toBe("/rad/izmisljeni-rad?tab=uvoz&cloudImport=failed");
    expect(fake.calls).toEqual([]);
  });

  it("is 404 for an unknown provider and for another's work, 403 where import is off", async () => {
    expect((await post(`${work("dropbox")}/connect`, { returnPath: "/" })).status).toBe(404);
    query.mockRejectedValueOnce(Object.assign(new Error("izmisljeno"), { code: "ZD403" }));
    const others = await post(`${work("google", "tudji-rad")}/connect`, { returnPath: "/" });
    expect(others.status).toBe(404);
    query.mockResolvedValueOnce(rows([{ outcome: "not_allowed" }]));
    const off = await post(`${work("google")}/connect`, { returnPath: "/" });
    expect(off.status).toBe(403);
    expect(await off.json()).toMatchObject({ error: "import_not_allowed" });
    expect(fake.calls).toEqual([]);
  });

  it("refuses a return path that leaves the application", async () => {
    for (const returnPath of [
      "//zlo.example.invalid/",
      "https://zlo.example.invalid/",
      "/\\zlo",
      "rad",
      "/a#b",
      // Dot segments that normalise to a scheme-relative address (Codex review, PR #1105).
      "/a/..//zlo.example.invalid",
      "/./%2e%2e//zlo.example.invalid",
      "/a/../..//zlo.example.invalid/x?y=1",
    ]) {
      const answer = await post(`${work()}/connect`, { returnPath });
      expect(answer.status).toBe(422);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("keeps a return path with dot segments only as the local path it resolves to", async () => {
    allowed();
    const started = await post(`${work()}/connect`, { returnPath: "/rad/../radovi/./x?tab=1" });
    const state = new URL(
      ((await started.json()) as { authorizationUrl: string }).authorizationUrl,
    ).searchParams.get("state");
    const back = await get(`/cloud-imports/microsoft/callback?error=access_denied&state=${state}`);
    expect(back.headers.get("location")).toBe("/radovi/x?tab=1&cloudImport=failed");
  });

  it("is 409 cloud_not_connected without a token, and the gate still comes first", async () => {
    allowed();
    const listed = await get(`${work()}/versions?fileRef=${encodeURIComponent(MS_FILE)}`);
    expect(listed.status).toBe(409);
    expect(await listed.json()).toMatchObject({ error: "cloud_not_connected" });
    query.mockResolvedValueOnce(rows([{ outcome: "not_allowed" }]));
    const off = await post(`${work()}/versions`, { fileRef: MS_FILE, versionId: "2.0" });
    expect(off.status).toBe(403);
    expect(fake.calls).toEqual([]);
  });

  it("refuses a malformed fileRef or a repeated query name before the database", async () => {
    for (const q of ["fileRef=..%2Fx", "fileRef=a&fileRef=b", "", "fileRef=a:b&extra=1"]) {
      expect((await get(`${work()}/versions?${q}`)).status).toBe(422);
    }
    expect(query).not.toHaveBeenCalled();
  });

  it("maps the provider's answers: another's file 404, a wrong form 422, not a DOCX 422", async () => {
    await connect();
    allowed();
    expect((await get(`${work()}/versions?fileRef=b!drugi:01TUDJA`)).status).toBe(404);
    allowed();
    const form = await get(`${work()}/versions?fileRef=bezDvotocke`);
    expect(form.status).toBe(422);
    allowed();
    const notDocx = await post(`${work()}/versions`, { fileRef: MS_FILE, versionId: "0.1" });
    expect(notDocx.status).toBe(422);
    expect(await notDocx.json()).toMatchObject({ error: "invalid_document" });
  });

  it("offers only the account's own versions of a shared file; a co-author's is 404 and never prepared", async () => {
    await connect();
    allowed();
    const listed = await get(`${work()}/versions?fileRef=${encodeURIComponent(MS_SHARED)}`);
    expect(listed.status).toBe(200);
    expect(
      ((await listed.json()) as { versions: { versionId: string }[] }).versions.map(
        (v) => v.versionId,
      ),
    ).toEqual(["4.0"]);
    allowed();
    const before = query.mock.calls.length;
    const coauthor = await post(`${work()}/versions`, { fileRef: MS_SHARED, versionId: "5.0" });
    expect(coauthor.status).toBe(404);
    expect(await coauthor.json()).toMatchObject({ error: "not_found" });
    // Only the gate ran: nothing reached prepare_import.
    expect(query.mock.calls.length).toBe(before + 1);
    expect(fake.calls.some((c) => c.url.includes("/versions/5.0/content"))).toBe(false);
  });
});

describe("binding to the session", () => {
  it("does not connect a session other than the one that started the consent", async () => {
    const { back } = await connect("microsoft", TOKEN, OTHER);
    expect(back.headers.get("location")).toBe("/rad/izmisljeni-rad?tab=uvoz&cloudImport=failed");
    expect(fake.calls).toEqual([]);
    allowed();
    expect(
      (await get(`${work()}/versions?fileRef=${encodeURIComponent(MS_FILE)}`, OTHER)).status,
    ).toBe(409);
  });

  it("uses a state once, and an unknown state goes back to /", async () => {
    const { state } = await connect();
    const again = await get(`/cloud-imports/microsoft/callback?code=${FAKE_CODE}&state=${state}`);
    expect(again.headers.get("location")).toBe("/?cloudImport=failed");
    const unknown = await get(
      `/cloud-imports/microsoft/callback?code=${FAKE_CODE}&state=izmisljeno`,
    );
    expect(unknown.status).toBe(303);
    expect(unknown.headers.get("location")).toBe("/?cloudImport=failed");
  });

  it("does not take a state of one provider at the other's callback, nor a refused consent", async () => {
    allowed();
    const started = await post(`${work("google")}/connect`, { returnPath: "/rad" });
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    const state = new URL(authorizationUrl).searchParams.get("state");
    const crossed = await get(`/cloud-imports/microsoft/callback?code=${FAKE_CODE}&state=${state}`);
    expect(crossed.headers.get("location")).toBe("/rad?cloudImport=failed");
    allowed();
    const again = await post(`${work("google")}/connect`, { returnPath: "/rad" });
    const second = new URL(((await again.json()) as { authorizationUrl: string }).authorizationUrl);
    const refused = await get(
      `/cloud-imports/google/callback?error=access_denied&state=${second.searchParams.get("state")}`,
    );
    expect(refused.headers.get("location")).toBe("/rad?cloudImport=failed");
    expect(fake.calls).toEqual([]);
  });

  it("forgets the token on disconnect and revokes it at Google", async () => {
    await connect("google");
    const before = (await (await get("/cloud-imports/providers")).json()) as {
      providers: { connected: boolean }[];
    };
    expect(before.providers.map((p) => p.connected)).toEqual([false, true]);
    const gone = await fetch(url("/cloud-imports/google/disconnect"), {
      method: "POST",
      headers: { origin: ORIGIN, ...cookieOf(TOKEN) },
    });
    expect(gone.status).toBe(204);
    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
    allowed();
    expect((await get(`${work("google")}/versions?fileRef=izmisljena`)).status).toBe(409);
  });

  it("cancels a started consent on disconnect: its callback fails without an exchange", async () => {
    allowed();
    const started = await post(`${work("google")}/connect`, { returnPath: "/rad" });
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    const state = new URL(authorizationUrl).searchParams.get("state");
    const gone = await fetch(url("/cloud-imports/google/disconnect"), {
      method: "POST",
      headers: { origin: ORIGIN, ...cookieOf(TOKEN) },
    });
    expect(gone.status).toBe(204);
    const back = await get(`/cloud-imports/google/callback?code=${FAKE_CODE}&state=${state}`);
    // The consent is gone, like an unknown state: back to /, nothing exchanged.
    expect(back.headers.get("location")).toBe("/?cloudImport=failed");
    expect(fake.calls).toEqual([]);
    allowed();
    expect((await get(`${work("google")}/versions?fileRef=izmisljena`)).status).toBe(409);
  });

  it("keeps no token from an exchange that ends after a disconnect, and revokes it", async () => {
    await server.close();
    fake = createFakeCloudProvider({ files });
    let exchanging!: () => void;
    const exchangeStarted = new Promise<void>((resolve) => (exchanging = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const gated: typeof fake.fetch = async (address, init) => {
      if (new URL(address).hostname === "oauth2.googleapis.com" && address.endsWith("/token")) {
        exchanging();
        await released;
      }
      return fake.fetch(address, init);
    };
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createCloudImportRoutes({
        imports: createImports(withActor),
        actors,
        sources,
        drive: createCloudDrive(configOf(ENV), gated),
        store: createCloudSessionStore(),
        appOrigin: ORIGIN,
      }),
    });
    allowed();
    const started = await post(`${work("google")}/connect`, { returnPath: "/rad" });
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    const state = new URL(authorizationUrl).searchParams.get("state");
    const callback = get(`/cloud-imports/google/callback?code=${FAKE_CODE}&state=${state}`);
    await exchangeStarted;
    const gone = await fetch(url("/cloud-imports/google/disconnect"), {
      method: "POST",
      headers: { origin: ORIGIN, ...cookieOf(TOKEN) },
    });
    expect(gone.status).toBe(204);
    expect(fake.revoked).toEqual([]);
    release();
    const back = await callback;
    expect(back.headers.get("location")).toBe("/rad?cloudImport=failed");
    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
    const after = (await (await get("/cloud-imports/providers")).json()) as {
      providers: { connected: boolean }[];
    };
    expect(after.providers.map((p) => p.connected)).toEqual([false, false]);
    allowed();
    expect((await get(`${work("google")}/versions?fileRef=izmisljena`)).status).toBe(409);
  });

  it("forgets a token the provider refuses", async () => {
    await server.close();
    fake = createFakeCloudProvider({ files, refuseToken: true });
    const store = createCloudSessionStore();
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createCloudImportRoutes({
        imports: createImports(withActor),
        actors,
        sources,
        drive: createCloudDrive(configOf(ENV), fake.fetch),
        store,
        appOrigin: ORIGIN,
      }),
    });
    await connect();
    allowed();
    expect((await get(`${work()}/versions?fileRef=${encodeURIComponent(MS_FILE)}`)).status).toBe(
      409,
    );
    expect(
      store.token(
        (await import("../../session/index.ts")).hashSessionToken(TOKEN).toString("hex"),
        "microsoft",
        Date.now(),
      ),
    ).toBeUndefined();
  });
});

describe("localReturnPath", () => {
  it("never gives a path that leaves the application", () => {
    for (const path of ["/a/..//x", "/..//x", "//x", "/\\x", "/%2e%2e//x", "/a/%2E%2E//x"])
      expect(localReturnPath(path), path).toBeNull();
    expect(localReturnPath("/a/b/../c?d=%2F%2F")).toBe("/a/c?d=%2F%2F");
    expect(localReturnPath("/")).toBe("/");
  });
});

describe("the institution's switch per source (PROC-DRIVE-PREKIDAC-SRV)", () => {
  it("offers no source to an institution without a setting, and each route says so", async () => {
    const providers = (await (await get("/cloud-imports/providers", OFF)).json()) as {
      providers: { provider: string; enabled: boolean; connected: boolean }[];
    };
    expect(providers.providers.map((p) => [p.provider, p.enabled, p.connected])).toEqual([
      ["microsoft", false, false],
      ["google", false, false],
    ]);
    for (const provider of ["microsoft", "google"]) {
      allowed();
      const started = await post(
        `${work(provider)}/connect`,
        { returnPath: "/rad/izmisljeni-rad?tab=uvoz" },
        OFF,
      );
      expect(started.status).toBe(503);
      expect(await started.json()).toMatchObject({ error: "cloud_import_disabled" });
      allowed();
      const listed = await get(
        `${work(provider)}/versions?fileRef=${encodeURIComponent(MS_FILE)}`,
        OFF,
      );
      expect(listed.status).toBe(503);
      allowed();
      const read = await post(
        `${work(provider)}/versions`,
        { fileRef: MS_FILE, versionId: "1.0" },
        OFF,
      );
      expect(read.status).toBe(503);
    }
    expect(fake.calls).toEqual([]);
  });

  it("does not finish a consent the institution switched off between connect and callback", async () => {
    // A switch that can change between the two steps (a setting is normally read once).
    let on = true;
    const flipping = { isOn: () => on };
    await server.close();
    fake = createFakeCloudProvider({ files });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createCloudImportRoutes({
        imports: createImports(withActor),
        actors,
        sources: flipping,
        drive: createCloudDrive(configOf(ENV), fake.fetch),
        store: createCloudSessionStore(),
        appOrigin: ORIGIN,
      }),
    });
    allowed();
    const started = await post(`${work("google")}/connect`, {
      returnPath: "/rad/izmisljeni-rad?tab=uvoz",
    });
    expect(started.status).toBe(200);
    const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
    const state = new URL(authorizationUrl).searchParams.get("state") ?? "";
    on = false;
    const back = await get(`/cloud-imports/google/callback?code=${FAKE_CODE}&state=${state}`);
    expect(back.status).toBe(303);
    expect(back.headers.get("location")).toContain("cloudImport=failed");
    // The code was never exchanged: the provider was not called.
    expect(fake.calls).toEqual([]);
  });

  it("is per source: one on, the other off", async () => {
    const onlyGoogle = institutionImportSourcesOf(
      new Map([["izmisljena-ustanova", { google: true, microsoft: false }]]),
    );
    await server.close();
    fake = createFakeCloudProvider({ files });
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: ORIGIN }),
      databases: createDatabases(),
      routes: createCloudImportRoutes({
        imports: createImports(withActor),
        actors,
        sources: onlyGoogle,
        drive: createCloudDrive(configOf(ENV), fake.fetch),
        store: createCloudSessionStore(),
        appOrigin: ORIGIN,
      }),
    });
    const providers = (await (await get("/cloud-imports/providers")).json()) as {
      providers: { provider: string; enabled: boolean }[];
    };
    expect(providers.providers.map((p) => [p.provider, p.enabled])).toEqual([
      ["microsoft", false],
      ["google", true],
    ]);
  });

  it("still lets a session disconnect when its institution has the source off", async () => {
    const response = await post("/cloud-imports/google/disconnect", {}, OFF);
    expect(response.status).toBe(204);
  });
});
