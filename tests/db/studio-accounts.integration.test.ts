// Local PostgreSQL only. Real HTTP login and callback via the in-process AAI-shaped
// identity provider. No external accounts, no production URLs and no pre-minted cookies.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  DEV_SIGNING_KEY_FILE,
  PersistentDevelopmentEd25519SigningKeyProvider,
} from "../../server/external/keys/index.ts";
import { InMemoryEvidencePayloadStore } from "../../server/external/storage/index.ts";
import { unzipSync } from "fflate";
import pg from "pg";
import { beforeAll, afterAll, it, expect } from "vitest";
import {
  createActorReader,
  createSecondFactorStatusReader,
  createSettingsWriter,
  createWebAuthnCredentials,
  totpAuth,
  createOpenSession,
  createWithActor,
  createWorkOpener,
} from "../../server/database/index.ts";
import { createOidcClient, loadAuthConfig } from "../../server/external/srce-auth/index.ts";
import {
  createAuthRoutes,
  createEvidenceCommitRouteFor,
  createEvidenceReplayRouteFor,
  createAttachmentRoutesFor,
  createDatabases,
  createEvidenceOpenRoute,
  createImportRoutesFor,
  createLayers,
  LOGIN_COOKIE_NAME,
  startServer,
  type AuthDeps,
  type Running,
} from "../../server/http/index.ts";
import { SESSION_COOKIE_NAME } from "../../server/session/index.ts";
import {
  CLIENT_ID,
  CLIENT_SECRET,
  ISSUER,
  createTestIdp,
  type TestAccount,
} from "../../test-support/test-idp/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

const url = requireLoopbackDatabaseUrl(
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  "Studio import needs an isolated loopback database.",
);
const dir = mkdtempSync(join(tmpdir(), "studio-native-"));
const seed = join(dir, "seed");
writeFileSync(seed, randomBytes(32), { mode: 0o600 });
const signer = new PersistentDevelopmentEd25519SigningKeyProvider(
  { NODE_ENV: "test", [DEV_SIGNING_KEY_FILE]: seed },
  resolve(import.meta.dirname, "../.."),
);
const payloads = new InMemoryEvidencePayloadStore();
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const admin = new pg.Pool({ connectionString: url, max: 1 });
const suffix = randomBytes(6).toString("hex");
const institution = randomUUID(),
  course = randomUUID(),
  assignment = randomUUID(),
  domain = randomUUID();
const homeOrg = "studio-" + suffix + ".ductus.test";
const origin = "https://ductus.test";
const redirect = origin + "/api/v1/auth/callback";
const env = {
  NODE_ENV: "test",
  DUCTUS_AUTH_PROVIDER: "aai-eduhr",
  OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_CLIENT_SECRET: CLIENT_SECRET,
  OIDC_ISSUER: ISSUER,
  OIDC_REDIRECT_URI: redirect,
};
const config = loadAuthConfig(env);
function account(name: string, staff = false): TestAccount {
  return {
    sub: "studio-" + suffix + "-" + name,
    uniqueId: name + "@" + homeOrg,
    homeOrg,
    givenName: name,
    familyName: "Primjerić",
    affiliation: [staff ? "djelatnik" : "student"],
  };
}
const idp = createTestIdp(account("Ana"), ISSUER, "aai");
const pools = new Map<string, pg.Pool>();
async function loginPool(role: "ductus_auth" | "ductus_app") {
  const name = "it_studio_" + suffix + "_" + role;
  const pass = randomBytes(24).toString("hex");
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE %I',$1::text,$2::text,$3::text) AS ddl",
    [name, pass, role],
  );
  await admin.query(ddl.rows[0]!.ddl);
  const local = new URL(url);
  local.username = name;
  local.password = pass;
  const pool = new pg.Pool({ connectionString: local.href, max: 4 });
  pools.set(name, pool);
  return pool;
}
let server: Running;
const endpoint = (path: string) => "http://127.0.0.1:" + server.port + path;
async function login(person: TestAccount) {
  idp.state.account = person;
  const start = await fetch(endpoint("/api/v1/auth/login"), { redirect: "manual" });
  expect(start.status).toBe(303);
  const attempt = start.headers.getSetCookie().find((c) => c.startsWith(LOGIN_COOKIE_NAME + "="));
  if (!attempt) throw Error("Missing local login flow");
  const back = new URL(String(idp.approve(new URL(start.headers.get("location")!), redirect)));
  expect(back.origin + back.pathname).toBe(redirect);
  const finish = await fetch(endpoint(back.pathname + back.search), {
    redirect: "manual",
    headers: { cookie: attempt.split(";")[0]! },
  });
  expect(finish.status).toBe(303);
  const cookie = finish.headers
    .getSetCookie()
    .find((c) => c.startsWith(SESSION_COOKIE_NAME + "=") && !c.includes("Max-Age=0"));
  if (!cookie) throw Error("A synthetic account did not receive a session");
  const result = await admin.query<{ id: string }>(
    "SELECT id FROM identity.user_account WHERE institution_id=$1 AND oidc_subject=$2",
    [institution, person.sub],
  );
  expect(result.rows).toHaveLength(1);
  return { id: result.rows[0]!.id, cookie: cookie.split(";")[0]! };
}
type Account = Awaited<ReturnType<typeof login>>;
let owner: Account, other: Account, teacher: Account;
beforeAll(async () => {
  const auth = await loginPool("ductus_auth");
  const app = await loginPool("ductus_app");
  const withActor = createWithActor(app);
  const load = (): AuthDeps => ({
    config,
    oidc: createOidcClient(config, idp.fetch),
    openSession: createOpenSession(auth),
    closeSession: async () => true,
    closeAllSessions: async () => undefined,
  });
  const main = {
    withActor,
    actorReader: createActorReader(withActor),
    workOpener: createWorkOpener(withActor),
    settingsWriter: createSettingsWriter(withActor),
    webauthnCredentials: createWebAuthnCredentials(withActor),
    totp: { ...totpAuth, status: createSecondFactorStatusReader(withActor) },
  };
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: origin }),
    routes: [
      ...createAuthRoutes(env, load),
      createEvidenceOpenRoute({
        actorReader: createActorReader(withActor),
        workOpener: createWorkOpener(withActor),
      }),
      ...createImportRoutesFor(main),
      ...createAttachmentRoutesFor(main, { NODE_ENV: "test" }, dir),
      createEvidenceCommitRouteFor(main, { signer, payloads }, true),
      createEvidenceReplayRouteFor(main, { payloads }),
    ],
  });
  const q = (sql: string, params: unknown[]) => admin.query(sql, params);
  await q("INSERT INTO identity.institution (id,slug,aai_home_org) VALUES ($1,$2,$3)", [
    institution,
    "it-studio-" + suffix,
    homeOrg,
  ]);
  await q("INSERT INTO identity.institution_issuer (institution_id,oidc_issuer) VALUES ($1,$2)", [
    institution,
    ISSUER,
  ]);
  await q(
    "INSERT INTO institution.institution_settings (institution_id,display_name,enrollment_attempt_limit,enrollment_attempt_window) VALUES ($1,'Studio test',5,'15 minutes')",
    [institution],
  );
  owner = await login(account("Ana"));
  other = await login(account("Borna"));
  teacher = await login(account("Iva", true));
  const head = await login(account("Luka", true));
  await admin.query("BEGIN");
  try {
    await q("SELECT institution.appoint_institution_admin($1,$2)", [head.id, "Studio " + suffix]);
    await q(
      "INSERT INTO institution.institution_role (institution_id,user_id,role,confirmed_by,confirmed_at) VALUES ($1,$2,'teacher',$3,now())",
      [institution, teacher.id, head.id],
    );
    await q(
      "INSERT INTO institution.course (id,institution_id,name,academic_year,ai_policy,created_by) VALUES ($1,$2,'Studio test','2026/2027','partially_allowed',$3)",
      [course, institution, teacher.id],
    );
    await q(
      "INSERT INTO institution.course_member (course_id,institution_id,user_id,role) VALUES ($1,$2,$3,'teacher'),($1,$2,$4,'student'),($1,$2,$5,'student')",
      [course, institution, teacher.id, owner.id, other.id],
    );
    await q(
      "INSERT INTO institution.assignment (id,course_id,institution_id,current_version,created_by) VALUES ($1,$2,$3,1,$4)",
      [assignment, course, institution, teacher.id],
    );
    await q(
      `INSERT INTO institution.assignment_version (assignment_id,version_no,title,instructions,work_type,opens_at,due_at,ai_policy,ai_purposes,evidence_profile,import_allowed,created_by)
     VALUES ($1,1,'Studio test','Izmišljeni zadatak.','essay',now(),now()+interval '30 days','partially_allowed','{proofreading}','basic',true,$2)`,
      [assignment, teacher.id],
    );
    await q(
      "INSERT INTO institution.notice_acknowledgment (assignment_id,version_no,student_id,institution_id) VALUES ($1,1,$2,$4),($1,1,$3,$4)",
      [assignment, owner.id, other.id, institution],
    );
    await q(
      "INSERT INTO evidence.domain (id,institution_id,region) VALUES ($1,$2,'eu-central-1')",
      [domain, institution],
    );
    const key = await signer.publicVerificationKey();
    if (!key.ok) throw Error("dev signer");
    await q(
      `INSERT INTO evidence.signing_key
    (key_id,key_version,evidence_domain_id,institution_id,purpose,algorithm,key_base64url,valid_from)
    VALUES ($1,$2,$3,$4,'receipt','Ed25519',$5,date_trunc('minute',now())-interval '1 day')`,
      [key.value.keyId, key.value.keyVersion, domain, institution, key.value.keyBase64Url],
    );
    await admin.query("COMMIT");
  } catch (e) {
    await admin.query("ROLLBACK");
    throw e;
  }
}, 30000);
afterAll(async () => {
  await server?.close();
  for (const [role, pool] of pools) {
    await pool.end();
    await admin.query("DROP ROLE IF EXISTS " + role);
  }
  await admin.end();
  rmSync(dir, { recursive: true, force: true });
});
async function request(path: string, who: Account | null, body?: unknown) {
  const response = await fetch(endpoint(path), {
    redirect: "manual",
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      ...(who ? { cookie: who.cookie } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json", "ductus-protocol": "1" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
async function open(who: Account) {
  const response = await request("/api/v1/evidence/open", who, {
    assignmentId: assignment,
    start: true,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  expect(typeof response.body.documentId).toBe("string");
  return (
    "/api/v1/works/" + encodeURIComponent(String(response.body.documentId)) + "/imports/studio"
  );
}
const packet = (file: string, packageHash: string) => ({
  fileBase64: readFileSync(
    new URL("./fixtures/studio/" + file + ".ductura", import.meta.url),
  ).toString("base64"),
  packageHash,
});
const history = packet(
  "history",
  "b795167061013d4ad3284127f8d0fbbb0badf7c61a93335b8b14c38104f2a451",
);
const repeat = packet("repeat", "651eb91bdae4461061559db021ccb53e48c493c7d403dea9ccdffc0b50cac950");
it("accepts six Studio blocks once per work after login and restricts the resulting metadata to the owner", async () => {
  const path = await open(owner);
  const second = await open(other);
  expect(path).not.toBe(second);
  expect((await request(path, null, history)).status).toBe(401);
  for (const person of [other, teacher])
    expect((await request(path, person, history)).status).toBe(404);
  expect((await request(path, owner, { ...history, packageHash: "a".repeat(64) })).status).toBe(
    422,
  );
  const answers = await Promise.all([request(path, owner, history), request(path, owner, history)]);
  for (const r of answers) expect(r.status, JSON.stringify(r.body)).toBe(200);
  const first = answers.find((r) => r.body.repeated === false)!.body;
  expect(answers.find((r) => r.body.repeated === true)?.body).toEqual({ ...first, repeated: true });
  expect(first.packageHash).toBe(history.packageHash);
  const ids = first.acceptedIds as string[];
  expect(new Set(ids).size).toBe(6);
  expect(first.skippedIds).toEqual([]);
  const detail = path + "/blocks/" + ids[0];
  for (const person of [other, teacher]) expect((await request(detail, person)).status).toBe(404);
  const kinds = ["text", "sketch", "ink", "model", "code", "image"];
  for (const [i, id] of ids.entries()) {
    const info = await request(path + "/blocks/" + id, owner);
    expect(info.status).toBe(200);
    expect(info.body).toEqual({
      blockId: id,
      importId: first.importId,
      packageHash: history.packageHash,
      kind: kinds[i],
      hash: expect.stringMatching(/^[a-f0-9]{64}$/),
      exportedAt: "2026-12-19T15:00:00.000Z",
      importedAt: expect.any(String),
      history: [0, 1].map((j) => ({
        at: new Date(Date.UTC(2026, 11, 19, 14, i, j)).toISOString(),
        hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        timing: "sample",
      })),
    });
  }
  const attachments = new Map<string, string>();
  const original = unzipSync(Buffer.from(history.fileBase64, "base64"));
  for (const [file, bytes] of Object.entries(original)) {
    if (!file.endsWith(".png")) continue;
    const hash = createHash("sha256").update(bytes).digest("hex");
    const imageBase64 = Buffer.from(bytes).toString("base64");
    const sent = await request(
      "/api/v1/student/assignments/" + assignment + "/attachments",
      owner,
      { imageBase64 },
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const { attachmentId, attachmentSha256 } = sent.body;
    expect(attachmentSha256).toBe(hash);
    const get = await request("/api/v1/work-attachments/" + attachmentId, owner);
    expect(get.status).toBe(200);
    expect(get.body.imageBase64).toBe(imageBase64);
    attachments.set(hash, String(attachmentId));
  }
  expect(attachments.size).toBe(4);

  const baseline = await request("/api/v1/evidence/open", owner, { assignmentId: assignment });
  const { documentId, evidenceProfileId } = baseline.body;
  // Synthetic canonical v4 output from the real TipTap editor. Preserve the
  // ordered keys and all content while binding it to this isolated HTTP session.
  function fixture(name: string): unknown {
    const json = readFileSync(
      new URL("./fixtures/studio/" + name + ".json", import.meta.url),
      "utf8",
    );
    return JSON.parse(json, (_key: string, value: unknown) => {
      if (
        value &&
        typeof value === "object" &&
        "attachmentSha256" in value &&
        "attachmentId" in value
      ) {
        const id = attachments.get(String(value.attachmentSha256));
        if (!id) throw Error("Missing test attachment");
        value.attachmentId = id;
      }
      return value;
    });
  }
  const document = JSON.stringify(fixture("document"));
  const sample = fixture("segment") as {
    documentId: string;
    evidenceProfileId: string;
    initialDocumentHash: string;
    finalDocumentHash: string;
    events: [{ afterDocumentHash: string; importId: string; importManifestSha256: string }];
  };
  sample.documentId = String(documentId);
  sample.evidenceProfileId = String(evidenceProfileId);
  sample.events[0].importId = String(first.importId);
  expect(sample.events[0].importManifestSha256).toBe(first.packageHash);
  sample.events[0].afterDocumentHash = sample.finalDocumentHash = digest(document);
  const segment = JSON.stringify(sample);
  expect(sample.initialDocumentHash).toBe(baseline.body.documentHash);
  const input = {
    documentId,
    clientTransactionId: "studio-" + randomUUID(),
    baseRevision: 0,
    segments: [Buffer.from(segment).toString("base64")],
    document: Buffer.from(document).toString("base64"),
  };
  const unrelated = segment.replace(String(first.importId), randomUUID());
  expect(
    (
      await request("/api/v1/evidence/commit/v4", owner, {
        ...input,
        clientTransactionId: "studio-" + randomUUID(),
        segments: [Buffer.from(unrelated).toString("base64")],
      })
    ).status,
  ).toBe(422);
  const commit = await request("/api/v1/evidence/commit/v4", owner, input);

  expect(commit.status, JSON.stringify(commit.body)).toBe(200);
  expect(commit.body).toMatchObject({ status: "committed", receipt: { status: "signed" } });
  const restored = await request("/api/v1/evidence/open", owner, { assignmentId: assignment });
  expect(restored.body.documentHash).toBe(digest(document));
  const replay = await request("/api/v1/evidence/replay", owner, { documentId, from: 0 });
  expect(replay.status).toBe(200);
  expect(replay.body).toMatchObject({
    segmentCount: 1,
    head: { segmentHash: digest(segment), segmentCount: 1 },
    segments: [segment],
  });

  const again = await request(path, owner, repeat);
  expect(again.status).toBe(200);
  expect(again.body).toMatchObject({ acceptedIds: [], skippedIds: ids, repeated: false });
  const separate = await request(second, other, repeat);
  expect(separate.status).toBe(200);
  expect(separate.body).toMatchObject({ acceptedIds: ids, skippedIds: [], repeated: false });
  expect((await request(second + "/blocks/" + ids[0], other)).body.history).toBeNull();
  expect((await request(detail, owner)).body.packageHash).toBe(history.packageHash);
});
