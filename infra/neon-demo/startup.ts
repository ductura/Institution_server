import { parse } from "yaml";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { checkDemo } from "./demo.ts";
import { requireDemoSource } from "./source-pin.ts";

requireDemoSource();
type Manifest = {
  services: [
    {
      plan: string;
      autoDeployTrigger: string;
      healthCheckPath?: string;
      envVars: { key: string; value?: string }[];
    },
  ];
};
const manifest: Manifest = parse(
  readFileSync(resolve(import.meta.dirname, "render.demo.yaml"), "utf8"),
);
const service = manifest.services[0];
assert.equal(service.plan, "free");
assert.equal(service.autoDeployTrigger, "off");
assert.equal(service.healthCheckPath, undefined);
const env = Object.fromEntries(
  service.envVars.map((v) => [v.key, v.value ?? randomBytes(32).toString("hex")]),
);
for (const name of [
  "APP_DATABASE_URL",
  "AUTH_DATABASE_URL",
  "LOGS_DATABASE_URL",
  "LEGAL_DATABASE_URL",
  "DEMO_STORE_URL",
]) {
  const role = name === "DEMO_STORE_URL" ? "store" : name.slice(0, name.indexOf("_")).toLowerCase();
  const host = role === "logs" ? "ep-tiny-cloud-bhx3hgfs" : "ep-quiet-lake-bhkc5p73";
  const db = ["logs", "legal"].includes(role) ? "ductus_" + role : "ductura";
  env[name] =
    "postgresql://ductura_stg_" +
    role +
    ":fixture@" +
    host +
    ".c-10.eu-central-1.aws.neon.tech/" +
    db +
    "?sslmode=verify-full";
}
// The server refuses to start with a key that is not 32 bytes in base64.
env.DUCTURA_TOTP_KEY = randomBytes(32).toString("base64");
env.DEMO_ED25519_PKCS8 = generateKeyPairSync("ed25519")
  .privateKey.export({ format: "der", type: "pkcs8" })
  .toString("base64url");
checkDemo(env);
const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
env.HOST = "127.0.0.1";
const address = socket.address();
assert.ok(address && typeof address !== "string");
env.PORT = String(address.port);
await new Promise((r) => socket.close(r));
const proc = spawn(
  process.execPath,
  [
    "--import",
    "./infra/neon-demo/no-network.mjs",
    "--disallow-code-generation-from-strings",
    "dist/neon-demo/server.js",
  ],
  { env, stdio: ["ignore", "pipe", "pipe"] },
);
const timeout = setTimeout(() => proc.kill(), 12000);
let listening = false;
proc.stdout.on("data", (chunk) => {
  if (chunk.toString().includes("server.listening")) {
    listening = true;
    proc.kill();
  }
});
proc.stderr.on("data", (chunk) => {
  if (!listening)
    console.error(
      chunk
        .toString()
        .replace(/postgresql:\S+/g, "[fixture]")
        .slice(0, 250),
    );
});
await once(proc, "exit");
clearTimeout(timeout);
assert.ok(listening, "Demo failed to listen");
console.log("Demo server startup OK (local fixture, no HTTP calls)");
