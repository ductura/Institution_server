// The real process of dist/server.js (S-1B-a, DAN-775): built with the same
// function as `pnpm build` into a temporary folder and started there, away
// from node_modules, so the one file is all it needs. A minimal environment of
// invented values; stopped with SIGTERM. No Docker: the database host is
// .invalid and nothing may connect to it at startup.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildServer, SERVER_NODE_FLAGS } from "../scripts/build/index.ts";

import { SERVER_VERSION } from "./config/index.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CANARY = "invented-canary-7f3a";
const DATABASE_URL = `postgres://app:${CANARY}@db.invalid:5432/ductura`;
// DAN-963: an invented key ARN; account 000000000000 is no real account.
const KMS = {
  DUCTUS_KMS_PROVIDER: "aws",
  DUCTUS_KMS_KEY_ID:
    "arn:aws:kms:eu-central-1:000000000000:key/0f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b",
  DUCTUS_KMS_REGION: "eu-central-1",
};
const VECTOR = JSON.parse(
  readFileSync(join(ROOT, "server/contracts/vectors/platform.health.get.json"), "utf8"),
) as {
  vectors: { name: string; response: { status: number; contentType: string; body: unknown } }[];
};

type Started = {
  child: ChildProcess;
  stdout: string[];
  stderr: string[];
  exit: Promise<number | null>;
};

let dir: string | undefined;
let outfile: string;
const children: ChildProcess[] = [];

function run(env: Record<string, string>): Started {
  // No inherited variables: only what the case names (and PATH for node).
  const child = spawn(process.execPath, [...SERVER_NODE_FLAGS, outfile], {
    cwd: dir,
    env: { PATH: process.env.PATH ?? "", OIDC_CLIENT_SECRET: CANARY, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  const stdout: string[] = [];
  const stderr: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => stdout.push(String(chunk)));
  child.stderr?.on("data", (chunk: Buffer) => stderr.push(String(chunk)));
  const exit = new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code)));
  return { child, stdout, stderr, exit };
}

async function listening(started: Started): Promise<number> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const line = started.stdout
      .join("")
      .split("\n")
      .find((l) => l.includes("server.listening"));
    if (line !== undefined) return (JSON.parse(line) as { port: number }).port;
    if (started.child.exitCode !== null) throw new Error(`exited: ${started.stderr.join("")}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("server did not start");
}

const start = async (env: Record<string, string> = {}): Promise<[Started, number]> => {
  const started = run({ PORT: "0", APP_DATABASE_URL: DATABASE_URL, ...env });
  return [started, await listening(started)];
};
const url = (port: number, path: string): string => `http://127.0.0.1:${port}${path}`;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "ductura-server-"));
  outfile = join(dir, "server.js");
  await buildServer(ROOT, outfile);
}, 60_000);

afterAll(() => {
  for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
  // A failed build must surface as itself, not as a TypeError here.
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

/** The problem body of a contract error (S-1L.3); the request id is new each time. */
const problem = (status: number, code: string, messageKey: string) => ({
  error: code,
  code,
  messageKey,
  status,
  requestId: expect.stringMatching(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  ),
});

describe("dist/server.js", () => {
  it("answers health as its contract vector, says nothing else and stops on SIGTERM", async () => {
    const [server, port] = await start();
    const response = await fetch(url(port, "/api/v1/health"), {
      headers: { cookie: "__Host-session=invented", authorization: "Bearer invented" },
    });
    // The main database is .invalid, so the answer is the `degraded` vector
    // (S-1M-a), with this build's own version in place of the vector's.
    const degraded = VECTOR.vectors.find((v) => v.name === "degraded");
    expect(response.status).toBe(degraded?.response.status);
    expect(response.headers.get("content-type")).toMatch(/^application\/json(;|$)/u);
    expect(await response.json()).toEqual({
      ...(degraded?.response.body as object),
      serverVersion: SERVER_VERSION,
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    // Only transport headers and the security headers of step 6 (S-1B-b)
    // besides the two above: no server, version or host.
    const ALLOWED = [
      "content-security-policy",
      "permissions-policy",
      "referrer-policy",
      "strict-transport-security",
      "x-content-type-options",
      "x-frame-options",
      "cache-control",
      "connection",
      "content-length",
      "content-type",
      "date",
      "keep-alive",
      "transfer-encoding",
    ];
    expect([...response.headers.keys()].filter((name) => !ALLOWED.includes(name))).toEqual([]);

    server.child.kill("SIGTERM");
    await server.exit;
    await expect(fetch(url(port, "/api/v1/health"))).rejects.toThrow();
    const output = server.stdout.join("") + server.stderr.join("");
    expect(output).not.toContain(CANARY);
    expect(server.stderr.join("")).toBe("");
  }, 20_000);

  it("refuses an unknown path, another method and a trailing slash in the contract format", async () => {
    const [server, port] = await start({ APP_ORIGIN: "https://ductura.invalid" });
    const unknown = await fetch(url(port, "/api/v1/nope?x=1"));
    expect([unknown.status, await unknown.json()]).toEqual([
      404,
      problem(404, "not_found", "errors.notFound"),
    ]);
    const slash = await fetch(url(port, "/api/v1/health/"));
    expect(slash.status).toBe(404);
    // Step 7 (S-1B-b) comes before the router: a POST without our Origin never reaches it.
    const foreign = await fetch(url(port, "/api/v1/health"), { method: "POST" });
    // 403 is a oneOf discriminated by the code: the full problem body (DAN-791).
    expect([foreign.status, await foreign.json()]).toEqual([
      403,
      problem(403, "origin_missing", "errors.originMissing"),
    ]);
    const post = await fetch(url(port, "/api/v1/health"), {
      method: "POST",
      headers: { origin: "https://ductura.invalid" },
    });
    expect([post.status, post.headers.get("allow"), await post.json()]).toEqual([
      405,
      "GET",
      problem(405, "method_not_allowed", "errors.methodNotAllowed"),
    ]);
    const head = await fetch(url(port, "/api/v1/health"), { method: "HEAD" });
    expect(head.status).toBe(405);
    server.child.kill("SIGTERM");
    await server.exit;
  }, 20_000);

  it.each([
    ["no APP_DATABASE_URL", { APP_DATABASE_URL: "" }, "APP_DATABASE_URL is not set"],
    [
      "a foreign URL",
      { APP_DATABASE_URL: `mysql://u:${CANARY}@db.invalid/x` },
      "APP_DATABASE_URL is not a postgres URL",
    ],
    ["a word as PORT", { PORT: `abc${CANARY}` }, "PORT is not a port number"],
    ["a PORT above 65535", { PORT: "70000" }, "PORT is not a port number"],
    ["an empty HOST", { HOST: "" }, "HOST is empty or has spaces"],
    [
      "an APP_ORIGIN with a path",
      { APP_ORIGIN: `https://${CANARY}.invalid/x` },
      "APP_ORIGIN is not a bare http(s) origin",
    ],
    [
      "a malformed operator client network",
      { OPERATOR_ALLOWED_NETWORKS: `${CANARY}.invalid/24` },
      "OPERATOR_ALLOWED_NETWORKS is not a list of addresses and CIDR ranges",
    ],
    // F4S-16: a development or test build never starts on a public https address.
    [
      "NODE_ENV test on a public https APP_ORIGIN",
      { NODE_ENV: "test", APP_ORIGIN: `https://${CANARY}.org` },
      "NODE_ENV development or test is refused with a public https APP_ORIGIN",
    ],
    [
      "NODE_ENV development on a public https OIDC_REDIRECT_URI",
      { NODE_ENV: "development", OIDC_REDIRECT_URI: `https://${CANARY}.org/api/v1/auth/callback` },
      "NODE_ENV development or test is refused with a public https OIDC_REDIRECT_URI",
    ],
    // S-1H.7 (DAN-938-1): the test mode never starts in production, and an
    // unknown mode never starts at all.
    [
      "DUCTURA_MODE test and NODE_ENV unset",
      { DUCTURA_MODE: "test" },
      "DUCTURA_MODE test is refused in production",
    ],
    [
      "DUCTURA_MODE test and NODE_ENV production",
      { DUCTURA_MODE: "test", NODE_ENV: "production" },
      "DUCTURA_MODE test is refused in production",
    ],
    [
      "DUCTURA_MODE test and NODE_ENV empty",
      { DUCTURA_MODE: "test", NODE_ENV: "" },
      "DUCTURA_MODE test is refused in production",
    ],
    [
      "DUCTURA_MODE test and NODE_ENV Test",
      { DUCTURA_MODE: "test", NODE_ENV: "Test" },
      "DUCTURA_MODE test is refused in production",
    ],
    [
      "DUCTURA_MODE test and NODE_ENV test and a line feed",
      { DUCTURA_MODE: "test", NODE_ENV: "test\n" },
      "DUCTURA_MODE test is refused in production",
    ],
    [
      "an unknown DUCTURA_MODE under NODE_ENV test",
      { NODE_ENV: "test", DUCTURA_MODE: `test${CANARY}` },
      "DUCTURA_MODE is not a known mode",
    ],
    // DAN-963: an incomplete KMS configuration never starts, in production
    // (NODE_ENV production or unset) as anywhere.
    [
      "only a KMS key under NODE_ENV production",
      { NODE_ENV: "production", DUCTUS_KMS_KEY_ID: `${KMS.DUCTUS_KMS_KEY_ID}${CANARY}` },
      "DUCTUS_KMS_PROVIDER is not set",
    ],
    [
      "only a KMS provider, NODE_ENV unset",
      { DUCTUS_KMS_PROVIDER: "aws" },
      "DUCTUS_KMS_KEY_ID is not set",
    ],
    [
      "a KMS key of another region under NODE_ENV production",
      { NODE_ENV: "production", ...KMS, DUCTUS_KMS_REGION: "eu-west-1" },
      "DUCTUS_KMS_KEY_ID is not in DUCTUS_KMS_REGION",
    ],
    [
      "a KMS provider aws with CRLF under NODE_ENV production",
      { NODE_ENV: "production", ...KMS, DUCTUS_KMS_PROVIDER: `aws\r\n${CANARY}` },
      "DUCTUS_KMS_PROVIDER is not a known provider",
    ],
  ])(
    "does not start with %s and names the variable, never the value",
    async (_, env, problem) => {
      const started = run({ PORT: "0", APP_DATABASE_URL: DATABASE_URL, ...env });
      // SRV-1812: EX_CONFIG and one structured line of server/log per problem.
      expect(await started.exit).toBe(78);
      const stderr = started.stderr.join("");
      expect(stderr).toContain(`"event":"startup.refused","fields":{"problem":"${problem}"}`);
      expect(stderr + started.stdout.join("")).not.toContain(CANARY);
      expect(started.stdout.join("")).not.toContain("server.listening");
    },
    20_000,
  );

  // DAN-963: the control of the KMS cases above. A complete configuration
  // starts in production: the startup check passes it (the signer is DAN-963-1b).
  it("starts with a complete KMS configuration under NODE_ENV production", async () => {
    const [, port] = await start({ NODE_ENV: "production", ...KMS });
    expect((await fetch(url(port, "/api/v1/health"))).status).toBe(200);
  });

  // S-1H.7 (DAN-938-1): the control of the cases above. The same mode under
  // NODE_ENV test starts and answers, so a refusal there is the guard's.
  it("starts with DUCTURA_MODE test under NODE_ENV test", async () => {
    const [server, port] = await start({ DUCTURA_MODE: "test", NODE_ENV: "test" });
    expect((await fetch(url(port, "/api/v1/health"))).status).toBe(200);
    server.child.kill("SIGTERM");
    await server.exit;
    expect(server.stderr.join("")).not.toContain("startup.refused");
  }, 20_000);

  // S-1E-a (DAN-808), D-09: the entry point mounts the login routes over its
  // own process environment. A server started with the fake provider and
  // NODE_ENV production, or without NODE_ENV, refuses sign-in on the neutral
  // 503 page: no attempt cookie, no variable name, no secret, in the answer
  // or in its output. Nothing here listens at the issuer: the refusal comes
  // from the configuration, before any request to a provider.
  it.each([["production"], [undefined]])(
    "D-09: mounts the login routes and refuses the fake provider with NODE_ENV %s",
    async (nodeEnv) => {
      const [server, port] = await start({
        ...(nodeEnv === undefined ? {} : { NODE_ENV: nodeEnv }),
        DUCTUS_AUTH_PROVIDER: "fake-oidc",
        OIDC_ISSUER: "http://127.0.0.1:9",
        OIDC_CLIENT_ID: "ductus-local",
        OIDC_REDIRECT_URI: "http://127.0.0.1:4000/api/v1/auth/callback",
      });
      for (const path of ["/api/v1/auth/login", "/api/v1/auth/callback?code=x&state=y"]) {
        const response = await fetch(url(port, path), { redirect: "manual" });
        expect(response.status, path).toBe(503);
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.getSetCookie()).toEqual([]);
        expect(response.headers.get("location")).toBeNull();
        const body = await response.text();
        expect(body).toContain('<html lang="hr">');
        expect(body).not.toMatch(/NODE_ENV|DUCTUS_AUTH_PROVIDER|OIDC_|fake|127\.0\.0\.1/u);
        expect(body).not.toContain(CANARY);
      }
      server.child.kill("SIGTERM");
      await server.exit;
      const output = server.stdout.join("") + server.stderr.join("");
      expect(output).not.toContain(CANARY);
      expect(output).not.toMatch(/OIDC_|DUCTUS_AUTH_PROVIDER/u);
      expect(server.stderr.join("")).toBe(
        "login failed config AuthConfigError\nlogin failed config AuthConfigError\n",
      );
    },
    20_000,
  );

  // SRV-1812 (M11.3): readiness is mounted. With the main database out of
  // reach (db.invalid) it is 503 with the contract's body, health stays 200,
  // and the one log line names a code, never the URL or its password.
  it("answers /api/v1/ready 503 while the main database is out of reach", async () => {
    const [server, port] = await start();
    const ready = await fetch(url(port, "/api/v1/ready"));
    const body = (await ready.json()) as { status: string; capabilities: Record<string, string> };
    expect([ready.status, ready.headers.get("retry-after")]).toEqual([503, "5"]);
    expect(body.status).toBe("unavailable");
    expect(body.capabilities.database).toBe("nedostupno");
    expect((await fetch(url(port, "/api/v1/health"))).status).toBe(200);
    server.child.kill("SIGTERM");
    await server.exit;
    const output = server.stdout.join("") + server.stderr.join("");
    expect(output).not.toContain(CANARY);
    expect(output).not.toContain("db.invalid");
    const line = server.stderr
      .join("")
      .split("\n")
      .find((l) => l.includes('"event":"ready.changed"'));
    expect(JSON.parse(line ?? "{}")).toMatchObject({
      level: "warn",
      fields: { ready: false, codes: { database: expect.stringMatching(/^[A-Za-z0-9_]{1,32}$/u) } },
    });
  }, 20_000);

  it("a second process on a taken port exits 1 and the first keeps answering", async () => {
    const [first, port] = await start();
    const second = run({ PORT: String(port), APP_DATABASE_URL: DATABASE_URL });
    expect(await second.exit).toBe(1);
    expect(second.stderr.join("")).toMatch(
      /^\{"time":"[^"]+","level":"error","event":"startup\.failed","fields":\{"code":"EADDRINUSE"\}\}\n$/u,
    );
    expect((await fetch(url(port, "/api/v1/health"))).status).toBe(200);
    first.child.kill("SIGTERM");
    await first.exit;
  }, 20_000);
});
