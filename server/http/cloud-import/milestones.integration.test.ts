// PROC-DRIVE-SRV (docs/contracts/milestone-cloud-import-v1.md): versions of one Google Drive
// document imported as versions of a work against a milestone, on a real server with the real
// readers, a scripted database transaction and the fake provider of
// test-support/cloud-drive-fake. The token is used once: forgotten when the import starts,
// revoked when it ends whatever the outcome, and never written to a log or an answer. A grant
// wider than drive.file keeps no token. All values are invented.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFakeCloudProvider,
  FAKE_ACCESS_TOKEN,
  FAKE_CODE,
  FAKE_SECRETS,
  fakeDocx,
} from "../../../test-support/cloud-drive-fake/index.ts";
import {
  createImports,
  createMilestoneCloudSources,
  type ActorTransaction,
  type WithActor,
} from "../../database/index.ts";
import {
  cloudDriveConfigOf,
  createCloudDrive,
  institutionImportSourcesOf,
} from "../../external/cloud-drive/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createCloudImportRoutes, createCloudSessionStore } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "A".repeat(43);
const actors = {
  currentActor: async (token: string) => ({
    userId: `izmisljeni-${token[0]}`,
    institutionId: "izmisljena-ustanova",
  }),
  currentActorWithInstitution: async (token: string) => ({
    ...(await actors.currentActor(token)),
    institutionSlug: "izmisljena-ustanova",
  }),
};
const sources = institutionImportSourcesOf(
  new Map([["izmisljena-ustanova", { google: true, microsoft: false }]]),
);
const ENV = {
  ["CLOUD_IMPORT_GOOGLE_CLIENT_ID"]: "izmisljeni-google-klijent",
  ["CLOUD_IMPORT_GOOGLE_CLIENT_SECRET"]: FAKE_SECRETS.google,
};
const AT = new Date("2026-11-21T09:00:00.000Z");
const FILE = "1izmisljeniDatoteka0001";
const MILESTONE = "5d1e2f3a-4b5c-4d6e-8f70-819a2b3c4d5e";
const VERSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const files = {
  google: {
    [FILE]: {
      mimeType: "application/vnd.google-apps.document",
      versions: [
        { id: "izmisljena-2", time: "2026-11-20T10:15:42Z", bytes: fakeDocx("Druga verzija.") },
        { id: "izmisljena-1", time: "2026-11-18T09:00:07Z", bytes: fakeDocx("Prva verzija.") },
        {
          id: "izmisljena-0",
          time: "2026-11-17T08:00:00Z",
          bytes: new TextEncoder().encode("nije dokument"),
        },
      ],
    },
  },
};

const query = vi.fn<ActorTransaction["query"]>();
const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
const rows = (list: Record<string, unknown>[]) => ({ rows: list, rowCount: list.length });
let server: Running;
let fake: ReturnType<typeof createFakeCloudProvider>;
let logged: string[];
/** Breaks the provider on purpose: the revoke answers 500 or throws, or reading throws. */
let trouble: { revoke?: "refuse" | "throw"; read?: boolean };
const troubled = (address: string, init: RequestInit): Promise<Response> => {
  const url = new URL(address);
  if (url.pathname === "/revoke" && trouble.revoke !== undefined) {
    fake.calls.push({ url: address, init });
    if (trouble.revoke === "throw") throw new Error(`pad opoziva ${FAKE_ACCESS_TOKEN}`);
    return Promise.resolve(new Response(null, { status: 500 }));
  }
  if (trouble.read === true && url.hostname === "www.googleapis.com") {
    throw new Error(`pad mreze ${FAKE_ACCESS_TOKEN}`);
  }
  return fake.fetch(address, init);
};

async function start(grantedScope?: string) {
  fake = createFakeCloudProvider({
    files,
    ...(grantedScope === undefined ? {} : { grantedScope }),
  });
  let secrets = 0;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createCloudImportRoutes({
      imports: createImports(withRefs(withActor)),
      milestones: createMilestoneCloudSources(withRefs(withActor)),
      actors,
      sources,
      drive: createCloudDrive(cloudDriveConfigOf(ENV), troubled),
      store: createCloudSessionStore(),
      appOrigin: ORIGIN,
      secret: () => `izmisljena-tajna-${String(++secrets).padStart(4, "0")}`,
    }),
  });
}

beforeEach(async () => {
  query.mockReset();
  logged = [];
  trouble = {};
  const keep = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(keep);
  }
  await start();
});
afterEach(async () => {
  await server.close();
  vi.restoreAllMocks();
});

const url = (path: string) => `http://127.0.0.1:${server.port}/api/v1${path}`;
const cookie = { cookie: `__Host-ductus_session=${TOKEN}` };
const work = (id = "izmisljeni-rad") => `/works/${id}/cloud-imports/google`;
const importPath = (id = "izmisljeni-rad", milestone = MILESTONE) =>
  `${work(id)}/milestones/${milestone}/versions`;
const post = (path: string, body: unknown) =>
  fetch(url(path), {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", ...cookie },
    body: JSON.stringify(body),
  });
const get = (path: string) => fetch(url(path), { headers: cookie, redirect: "manual" });
const allowed = () => query.mockResolvedValueOnce(rows([{ outcome: "allowed" }]));
/** A prepare row; each prepare is its own statement in PostgreSQL, so later ones are later. */
const prepared = (at: Date = AT) =>
  query.mockResolvedValueOnce(rows([{ outcome: "prepared", preparedAt: at }]));
const providerCalls = () =>
  fake.calls.filter((call) => !new URL(call.url).pathname.endsWith("/token"));

async function connect() {
  allowed();
  const started = await post(`${work()}/connect`, { returnPath: "/rad/izmisljeni-rad" });
  expect(started.status).toBe(200);
  const { authorizationUrl } = (await started.json()) as { authorizationUrl: string };
  const consent = new URL(authorizationUrl);
  const state = consent.searchParams.get("state") ?? "";
  const back = await get(`/cloud-imports/google/callback?code=${FAKE_CODE}&state=${state}`);
  return { consent, back };
}

/** Nothing the server wrote, answered or sent to the database carries the token. */
function expectNoTokenAnywhere(answers: string[]) {
  expect(logged.join("\n")).not.toContain(FAKE_ACCESS_TOKEN);
  for (const answer of answers) expect(answer).not.toContain(FAKE_ACCESS_TOKEN);
  expect(JSON.stringify(query.mock.calls)).not.toContain(FAKE_ACCESS_TOKEN);
}

describe("a cloud import against a milestone", () => {
  it("asks only drive.file, keeps every version with Google's time and revokes the token", async () => {
    const { consent } = await connect();
    expect(consent.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");

    allowed();
    prepared();
    prepared(new Date("2026-11-21T09:00:00.417Z"));
    const answer = await post(importPath(), {
      fileRef: FILE,
      versionIds: ["izmisljena-2", "izmisljena-1"],
    });
    const text = await answer.text();
    expect(answer.status).toBe(201);
    const { versions } = JSON.parse(text) as { versions: Record<string, unknown>[] };
    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({
      milestoneId: MILESTONE,
      source: "import",
      evidenceKind: "imported",
      provider: "google",
      providerSavedAt: "2026-11-20T10:15:00.000Z",
      fileFormat: "docx",
      expiresAt: "2026-11-21T10:00:00.000Z",
      content: { nodes: [{ children: [{ text: "Druga verzija." }] }] },
    });
    // Each version expires 60 minutes from its own prepare time, as confirm enforces.
    expect(versions[1]).toMatchObject({
      providerSavedAt: "2026-11-18T09:00:00.000Z",
      expiresAt: "2026-11-21T10:00:00.417Z",
    });
    expect(versions[0]!.versionId).toMatch(VERSION_ID);
    expect(versions[0]!.versionId).not.toBe(versions[1]!.versionId);

    // Each version is prepared with the provider and its time; no file id or token.
    const prepares = query.mock.calls.slice(-2);
    for (const [sql, params] of prepares) {
      expect(sql).toContain("collaboration.prepare_cloud_milestone_version");
      expect(params?.slice(0, 2)).toEqual(["izmisljeni-rad", MILESTONE]);
      expect(params?.[7]).toBe("google");
      expect(JSON.stringify(params)).not.toContain(FILE);
    }
    expect(prepares[0]![1]![8]).toBe("2026-11-20T10:15:00.000Z");

    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
    expectNoTokenAnywhere([text]);

    // One import per consent: the token is gone, a second import needs a new connection.
    allowed();
    const again = await post(importPath(), { fileRef: FILE, versionIds: ["izmisljena-1"] });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "cloud_not_connected" });
  });

  it("ARH-S9b: the same request key prepares the same versions again after a new consent", async () => {
    const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
    const send = async (requestKey: string, versionIds: string[]) => {
      await connect();
      allowed();
      // After the gate: no stored answer, then the key is remembered with the versions.
      const from = query.mock.calls.length + 3;
      query.mockResolvedValueOnce(rows([])).mockResolvedValueOnce(rows([]));
      for (let n = 0; n < versionIds.length; n += 1)
        query.mockResolvedValueOnce(
          rows([{ outcome: "prepared", preparedAt: AT, replayed: false }]),
        );
      const answer = await post(importPath(), { fileRef: FILE, versionIds, requestKey });
      expect(answer.status).toBe(201);
      expect(query.mock.calls[from - 2]![0]).toContain("read_cloud_milestone_import($1");
      expect(query.mock.calls[from - 1]![0]).toContain("keep_cloud_milestone_import_key($1");
      const kept = query.mock.calls.slice(from);
      for (const [sql] of kept)
        expect(sql).toContain("collaboration.prepare_cloud_milestone_version_once($1");
      return { body: (await answer.json()) as unknown, sent: kept.map(([, values]) => values!) };
    };
    const both = ["izmisljena-2", "izmisljena-1"];
    const first = await send(KEY, both);
    expect(await send(KEY.toLowerCase(), both)).toEqual(first);
    // The id that would follow: a longer list stored under the key is found by it.
    expect(first.sent[0]![9]).toBeNull();
    expect(first.sent[1]![9]).toMatch(VERSION_ID);
    const shorter = await send(KEY, both.slice(0, 1));
    expect(shorter.sent[0]![9]).toBe(first.sent[1]![2]);
    const other = await send("0f0f0f0f-0000-4000-8000-0000000000ac", both);
    expect(other.sent[0]![2]).not.toBe(first.sent[0]![2]);
  });

  it("ARH-S9b: a repeat is answered from the first outcome, without a connection or the provider", async () => {
    await connect();
    allowed();
    query.mockResolvedValueOnce(rows([])).mockResolvedValueOnce(rows([]));
    const versionIds = ["izmisljena-2", "izmisljena-1"];
    for (let n = 0; n < versionIds.length; n += 1)
      query.mockResolvedValueOnce(rows([{ outcome: "prepared", preparedAt: AT, replayed: false }]));
    const requestKey = "0f0f0f0f-0000-4000-8000-0000000000ab";
    const body = { fileRef: FILE, versionIds, requestKey };
    const first = await post(importPath(), body);
    expect(first.status).toBe(201);
    const [read, remembered, ...kept] = query.mock.calls.slice(-4);
    // The database sees a digest of what was asked, never an id of the provider.
    expect(remembered![1]![3]).toMatch(/^[0-9a-f]{64}$/u);
    expect(remembered![1]![3]).toBe(read![1]![3]);
    expect(JSON.stringify([read, remembered])).not.toContain("izmisljena-");
    expect(JSON.stringify([read, remembered])).not.toContain(FILE);

    const calls = fake.calls.length;
    allowed();
    query.mockResolvedValueOnce(
      rows(
        kept.map(([, values]) => ({
          versionId: values![2],
          fileFormat: values![3],
          rawByteLength: values![4],
          content: values![5],
          contentSha256: values![6],
          provider: values![7],
          providerSavedAt: new Date(String(values![8])),
          preparedAt: AT,
        })),
      ),
    );
    const again = await post(importPath(), body);
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(await first.json());
    expect(fake.calls).toHaveLength(calls);
  });

  it("ARH-S9b: without a stored answer a repeat still needs a connection, and no right is 404", async () => {
    const body = {
      fileRef: FILE,
      versionIds: ["izmisljena-1"],
      requestKey: "0f0f0f0f-0000-4000-8000-0000000000ab",
    };
    allowed();
    query.mockResolvedValueOnce(rows([]));
    const none = await post(importPath(), body);
    expect(none.status).toBe(409);
    expect(await none.json()).toMatchObject({ error: "cloud_not_connected" });
    allowed();
    query.mockRejectedValueOnce(Object.assign(new Error("izmisljeno"), { code: "ZD403" }));
    expect((await post(importPath(), body)).status).toBe(404);
    expect(providerCalls()).toEqual([]);
  });

  it("ARH-S9b: other versions under a used key are 422, a malformed key asks no one", async () => {
    await connect();
    allowed();
    query.mockRejectedValueOnce(Object.assign(new Error("izmisljeno"), { code: "ZD409" }));
    const body = { fileRef: FILE, versionIds: ["izmisljena-1"] };
    const requestKey = "0f0f0f0f-0000-4000-8000-0000000000ab";
    expect((await post(importPath(), { ...body, requestKey })).status).toBe(422);
    query.mockClear();
    expect((await post(importPath(), { ...body, requestKey: "nije-uuid" })).status).toBe(422);
    expect(query).not.toHaveBeenCalled();
  });

  it("ARH-S9b: a used key with another file or other versions is 422 and reads nothing", async () => {
    const both = ["izmisljena-2", "izmisljena-1"];
    const requestKey = "0f0f0f0f-0000-4000-8000-0000000000ab";
    await connect();
    // As the database does: the first digest stays with the key, another one is refused.
    let kept: unknown;
    query.mockImplementation((async (sql: string, values: unknown[]) => {
      if (sql.includes("read_cloud_milestone_import(")) {
        if (kept !== undefined && kept !== values[3])
          throw Object.assign(new Error("izmisljeno"), { code: "ZD409" });
        return rows([]);
      }
      if (sql.includes("keep_cloud_milestone_import_key(")) {
        kept = values[3];
        return rows([]);
      }
      if (sql.includes("prepare_cloud_milestone_version_once("))
        return rows([{ outcome: "prepared", preparedAt: AT, replayed: false }]);
      return rows([{ outcome: "allowed" }]);
    }) as never);
    const send = (body: object) => post(importPath(), { requestKey, ...body });
    expect((await send({ fileRef: FILE, versionIds: both })).status).toBe(201);
    expect(kept).toMatch(/^[0-9a-f]{64}$/u);

    const calls = fake.calls.length;
    for (const changed of [
      { fileRef: "1izmisljeniDatoteka0002", versionIds: both },
      { fileRef: FILE, versionIds: ["izmisljena-2", "izmisljena-0"] },
      { fileRef: FILE, versionIds: [...both].reverse() },
      { fileRef: FILE, versionIds: both.slice(0, 1) },
    ]) {
      const refused = await send(changed);
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({ error: "invalid_input" });
    }
    // The same request is not refused: with no stored answer it only lacks a connection.
    expect((await send({ fileRef: FILE, versionIds: both })).status).toBe(409);
    expect(fake.calls).toHaveLength(calls);
  });

  it("revokes the token and keeps nothing when the provider does not show a version", async () => {
    await connect();
    allowed();
    const answer = await post(importPath(), { fileRef: FILE, versionIds: ["nepostojeca"] });
    expect(answer.status).toBe(404);
    expect(query.mock.calls.some(([sql]) => String(sql).includes("prepare_cloud"))).toBe(false);
    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
    expectNoTokenAnywhere([await answer.text()]);
  });

  it("revokes the token and logs only a fixed class when the database fails", async () => {
    await connect();
    allowed();
    query.mockRejectedValueOnce(
      Object.assign(new Error(`neuspjeh ${FAKE_ACCESS_TOKEN}`), { code: "XX000" }),
    );
    const answer = await post(importPath(), { fileRef: FILE, versionIds: ["izmisljena-2"] });
    expect(answer.status).toBe(503);
    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
    expectNoTokenAnywhere([await answer.text()]);
  });

  it("rolls back every version of a submitted work: 403, and the token is still revoked", async () => {
    await connect();
    allowed();
    prepared();
    query.mockResolvedValueOnce(rows([{ outcome: "not_allowed" }]));
    const answer = await post(importPath(), {
      fileRef: FILE,
      versionIds: ["izmisljena-2", "izmisljena-1"],
    });
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ error: "import_not_allowed" });
    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
  });

  it("revokes the token when a version is not a usable document: 422", async () => {
    await connect();
    allowed();
    const answer = await post(importPath(), { fileRef: FILE, versionIds: ["izmisljena-0"] });
    expect(answer.status).toBe(422);
    expect(await answer.json()).toMatchObject({ error: "invalid_document" });
    expect(query.mock.calls.some(([sql]) => String(sql).includes("prepare_cloud"))).toBe(false);
    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
  });

  it("is 503 and still revokes when the provider breaks while reading, with no token in a log", async () => {
    await connect();
    allowed();
    trouble.read = true;
    const answer = await post(importPath(), { fileRef: FILE, versionIds: ["izmisljena-2"] });
    expect(answer.status).toBe(503);
    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
    expectNoTokenAnywhere([await answer.text()]);
  });

  for (const revoke of ["refuse", "throw"] as const) {
    it(`keeps the answer when the revoke ${revoke === "throw" ? "throws" : "is refused"}, with no token in a log`, async () => {
      await connect();
      allowed();
      prepared();
      trouble.revoke = revoke;
      const answer = await post(importPath(), { fileRef: FILE, versionIds: ["izmisljena-2"] });
      expect(answer.status).toBe(201);
      expect(fake.calls.filter((call) => new URL(call.url).pathname === "/revoke")).toHaveLength(1);
      expectNoTokenAnywhere([await answer.text()]);
    });
  }

  it("is 503 cloud_import_disabled for OneDrive, with no call to a provider", async () => {
    const before = fake.calls.length;
    allowed();
    const answer = await post(
      `/works/izmisljeni-rad/cloud-imports/microsoft/milestones/${MILESTONE}/versions`,
      { fileRef: FILE, versionIds: ["izmisljena-2"] },
    );
    expect(answer.status).toBe(503);
    expect(await answer.json()).toMatchObject({ error: "cloud_import_disabled" });
    expect(fake.calls).toHaveLength(before);
  });

  it("is 404 for another student's work with no call to the provider, and the token stays", async () => {
    await connect();
    const before = providerCalls().length;
    query.mockRejectedValueOnce(Object.assign(new Error("izmisljeno"), { code: "ZD403" }));
    const answer = await post(importPath("tudji-rad"), {
      fileRef: FILE,
      versionIds: ["izmisljena-2"],
    });
    expect(answer.status).toBe(404);
    expect(providerCalls()).toHaveLength(before);
    expect(fake.revoked).toEqual([]);
  });

  it("refuses a repeated version or a malformed milestone before the database and the provider", async () => {
    await connect();
    const before = fake.calls.length;
    const repeated = await post(importPath(), {
      fileRef: FILE,
      versionIds: ["izmisljena-2", "izmisljena-2"],
    });
    expect(repeated.status).toBe(422);
    const milestone = await post(importPath("izmisljeni-rad", "nije-etapa"), {
      fileRef: FILE,
      versionIds: ["izmisljena-2"],
    });
    expect(milestone.status).toBe(404);
    expect(query.mock.calls).toHaveLength(1); // the connect's gate only
    expect(fake.calls).toHaveLength(before);
  });
});

describe("a grant wider than drive.file", () => {
  it("keeps no token, so the import is 409 and the provider is never read", async () => {
    await server.close();
    await start("https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive");
    const { back } = await connect();
    expect(back.headers.get("location")).toContain("cloudImport=failed");
    // The over-broad token is revoked at Google at once, not only forgotten.
    expect(fake.revoked).toEqual([FAKE_ACCESS_TOKEN]);
    allowed();
    const answer = await post(importPath(), { fileRef: FILE, versionIds: ["izmisljena-2"] });
    expect(answer.status).toBe(409);
    expect(fake.calls.some((call) => new URL(call.url).hostname === "www.googleapis.com")).toBe(
      false,
    );
    expectNoTokenAnywhere([await answer.text()]);
  });
});

describe("the source of a version", () => {
  const sourcePath = (versionId = "0b6f3c4d-1e2a-4b5c-8d9e-0f1a2b3c4d5e") =>
    `/works/izmisljeni-rad/milestone-versions/${versionId}/cloud-source`;

  it("gives the provider and its time of an imported version", async () => {
    query.mockResolvedValueOnce(
      rows([{ provider: "google", providerSavedAt: new Date("2026-11-20T10:15:00.000Z") }]),
    );
    const answer = await get(sourcePath());
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      versionId: "0b6f3c4d-1e2a-4b5c-8d9e-0f1a2b3c4d5e",
      source: "import",
      provider: "google",
      providerSavedAt: "2026-11-20T10:15:00.000Z",
    });
  });

  it("is one 404 for a version not from a cloud drive, another's and a malformed id", async () => {
    query.mockResolvedValueOnce(rows([]));
    expect((await get(sourcePath())).status).toBe(404);
    query.mockRejectedValueOnce(Object.assign(new Error("izmisljeno"), { code: "ZD403" }));
    expect((await get(sourcePath())).status).toBe(404);
    expect((await get(sourcePath("nije-uuid"))).status).toBe(404);
  });

  it("is 401 without a session", async () => {
    const answer = await fetch(url(sourcePath()));
    expect(answer.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });
});
