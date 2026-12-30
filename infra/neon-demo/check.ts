import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { createRegistry } from "../../server/database/index.ts";
import { checkDemo, demoSigner, demoStorage } from "./demo.ts";
import { requireDemoSource } from "./source-pin.ts";

requireDemoSource();
const main = "ep-quiet-lake-bhkc5p73.c-10.eu-central-1.aws.neon.tech";
const logs = "ep-tiny-cloud-bhx3hgfs.c-10.eu-central-1.aws.neon.tech";
const url = (role: string, host = main, db = "ductura") =>
  "postgresql://ductura_stg_" + role + ":fixture@" + host + "/" + db + "?sslmode=verify-full";
const settings = Object.fromEntries([
  ["DUCTURA_DEPLOYMENT", "staging"],
  ["APP_ORIGIN", "https://ductura-staging.vercel.app"],
  ["DUCTUS_AUTH_PROVIDER", "fake-oidc"],
  ["OIDC_ISSUER", "https://ductura-fake-oidc-staging.onrender.com"],
  ["METRICS_INTERVAL_MS", "3600000"],
  ["APP_DATABASE_URL", url("app")],
  ["AUTH_DATABASE_URL", url("auth")],
  ["DEMO_STORE_URL", url("store")],
  ["LOGS_DATABASE_URL", url("logs", logs, "ductus_logs")],
  ["LEGAL_DATABASE_URL", url("legal", main, "ductus_legal")],
]);
checkDemo(settings);
for (const [name, value] of [
  ["APP_ORIGIN", "https://ductura.org"],
  ["DUCTURA_DEPLOYMENT", "production"],
  ["DUCTUS_AUTH_PROVIDER", "aai-eduhr"],
  ["AWS_REGION", "eu-west-1"],
  ["APP_DATABASE_URL", url("app", "example.org")],
  ["DEMO_STORE_URL", url("store") + "&sslmode=disable"],
] as const)
  assert.throws(() => checkDemo({ ...settings, [name]: value }));
const key = generateKeyPairSync("ed25519")
  .privateKey.export({ format: "der", type: "pkcs8" })
  .toString("base64url");
const body = Buffer.from(
  JSON.stringify({ title: "Ogledni rad", text: "Čuvam tekst višestrukih izmjena." }),
);
const receipt = await demoSigner(key).sign(body);
assert.ok(receipt.ok);
const signer = demoSigner(key);
assert.deepEqual(await signer.verify(body, receipt.value), { ok: true, value: true });
assert.deepEqual(await signer.verify(Buffer.from("promjena"), receipt.value), {
  ok: true,
  value: false,
});
console.log("Demo isolation and signatures OK");
const bin = process.env.DUCTURA_PG_BIN_DIR || resolve(import.meta.dirname, "../../../runtime/bin");
const temp = mkdtempSync(resolve(tmpdir(), "ductura-demo-check-"));
const data = resolve(temp, "pg");
const pw = randomBytes(24).toString("hex");
const file = resolve(temp, "init");
const listener = createServer();
await new Promise<void>((r) => listener.listen(0, "127.0.0.1", r));
const addressInfo = listener.address();
assert.ok(addressInfo && typeof addressInfo !== "string");
const { port } = addressInfo;
await new Promise((r) => listener.close(r));
const cmd = (name: string, args: string[]) =>
  execFileSync(resolve(bin, process.platform === "win32" ? name + ".exe" : name), args, {
    stdio: "ignore",
    timeout: 35000,
  });
const registry = createRegistry(
  { APP_DATABASE_URL: `postgresql://demo_test:${pw}@127.0.0.1:${port}/postgres` },
  { settings: (connectionString) => ({ connectionString }) },
);
const client = () => registry.pool("main").connect();
let started = false;
let db;
try {
  writeFileSync(file, pw);
  cmd("initdb", [
    "-D",
    data,
    "-U",
    "demo_test",
    "--auth=scram-sha-256",
    "--pwfile=" + file,
    "--locale=C",
    "-E",
    "UTF8",
  ]);
  rmSync(file);
  cmd("pg_ctl", [
    "-D",
    data,
    "-l",
    resolve(temp, "pg.log"),
    "-o",
    "-p " + port + " -h 127.0.0.1",
    "-w",
    "start",
  ]);
  started = true;
  db = await client();
  await db.query("CREATE ROLE ductura_stg_store NOLOGIN");
  await db.query(readFileSync(resolve(import.meta.dirname, "store.sql"), "utf8"));
  await db.query("SET ROLE ductura_stg_store");
  const institutionId = "00000000-0000-4000-8000-000000000001";
  const address = {
    institutionId,
    evidencePackageId: "demo-1",
    segmentHash: createHash("sha256").update(body).digest("hex"),
  };
  const stored = { ...address, canonicalPayload: body.toString() };
  const store = demoStorage(db, institutionId);
  assert.deepEqual(await store.verifyAll(), { demo: "verified" });
  const put = await store.putImmutable(stored);
  assert.equal(put.status, "stored");
  assert.equal((await store.putImmutable(stored)).status, "existing");
  assert.equal(
    (await store.putImmutable({ ...stored, canonicalPayload: "changed" })).status,
    "invalid",
  );
  assert.equal(
    (await store.headImmutable({ ...address, payloadBytes: body.length })).status,
    "present",
  );
  db.release(true);
  db = undefined;
  db = await client();
  await db.query("SET ROLE ductura_stg_store");
  const reopened = demoStorage(db, institutionId);
  const read = await reopened.readImmutable(address);
  assert.equal(read.status, "found");
  assert.deepEqual(read.bytes, body);
  assert.deepEqual(await signer.verify(read.bytes, receipt.value), { ok: true, value: true });
  assert.equal(
    (await reopened.readImmutable({ ...address, institutionId: institutionId.replace(/1$/, "2") }))
      .status,
    "unavailable",
  );
  console.log("Postgres store, retry, integrity, isolation and reconnect OK");
} finally {
  db?.release(true);
  await registry.close();
  if (started) cmd("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
}
