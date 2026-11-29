import assert from "node:assert/strict";
import { isAbsolute, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createLocalEnvironment,
  parseStorageDomainsLine,
  pnpmInvocation,
  runLocalLifecycle,
} from "./up.mjs";

const DOMAINS_LINE = `EVIDENCE_STORAGE_DOMAINS=${JSON.stringify({ requestTimeoutMs: 10000, domains: [{ label: "local-demo-fakultet" }] })}`;
/** Fake node runner: records the script, answers like the storage script. */
const fakeNode =
  (calls, overrides = {}) =>
  async (script) => {
    calls.push(script);
    if (overrides[script]) return overrides[script];
    return {
      code: 0,
      stdout: script.endsWith("evidence-storage-domain.mjs") ? `${DOMAINS_LINE}\n` : "{}\n",
    };
  };

test("local run starts the active pnpm CLI through Node without a shell", () => {
  assert.deepEqual(
    pnpmInvocation(
      { npm_execpath: "C:\\Program Files\\pnpm\\pnpm.cjs" },
      "stack:up",
      "win32",
      "C:\\Program Files\\nodejs\\node.exe",
    ),
    {
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: ["C:\\Program Files\\pnpm\\pnpm.cjs", "stack:up"],
    },
  );
});

test("local run requires pnpm lifecycle context for a safe Windows launch", () => {
  assert.throws(() => pnpmInvocation({}, "stack:up", "win32"), /Run it through pnpm/);
});

test("local run uses the pnpm executable directly outside Windows", () => {
  assert.deepEqual(pnpmInvocation({}, "stack:up", "linux"), {
    command: "pnpm",
    args: ["stack:up"],
  });
});

test("local environment uses only local Compose services and creates an auth password", () => {
  const env = createLocalEnvironment({
    S3_ENDPOINT: "https://storage.example.test",
    SMTP_URL: "smtp://mail.example.test:587",
    DUCTUS_AUTH_PROVIDER: "external-provider",
  });
  const app = new URL(env.APP_DATABASE_URL);
  const auth = new URL(env.AUTH_DATABASE_URL);

  assert.equal(env.DATABASE_URL, "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura");
  assert.equal(app.hostname, "127.0.0.1");
  assert.equal(app.port, "54329");
  assert.equal(app.pathname, "/ductura");
  assert.equal(decodeURIComponent(app.username), "ductus_app_local");
  assert.equal(auth.hostname, "127.0.0.1");
  assert.equal(auth.port, "54329");
  assert.equal(auth.pathname, "/ductura");
  assert.equal(decodeURIComponent(auth.username), "ductus_auth_local");
  assert.equal(decodeURIComponent(auth.password), env.DUCTUS_AUTH_LOCAL_PASSWORD);
  assert.ok(env.DUCTUS_AUTH_LOCAL_PASSWORD.length >= 16);
  assert.equal(env.S3_ENDPOINT, "http://127.0.0.1:9100");
  assert.equal(env.S3_ACCESS_KEY_ID, "ductus-local");
  assert.equal(env.S3_SECRET_ACCESS_KEY, "ductus-local-only");
  assert.equal(env.MAILPIT_URL, "http://127.0.0.1:8025");
  assert.equal(env.SMTP_URL, "smtp://127.0.0.1:1025");
  assert.equal(env.DUCTUS_AUTH_PROVIDER, "fake-oidc");
  assert.equal(env.OIDC_ISSUER, "http://localhost:8090");
  assert.equal(env.NODE_ENV, "development");
});

test("local environment gives db:migrate a worker login password, its own or a fresh random one", () => {
  const generated = createLocalEnvironment({});
  assert.ok(generated.DUCTUS_WORKER_LOCAL_PASSWORD.length >= 16);
  assert.notEqual(generated.DUCTUS_WORKER_LOCAL_PASSWORD, generated.DUCTUS_AUTH_LOCAL_PASSWORD);
  assert.notEqual(
    createLocalEnvironment({}).DUCTUS_WORKER_LOCAL_PASSWORD,
    generated.DUCTUS_WORKER_LOCAL_PASSWORD,
  );
  const own = "w".repeat(20);
  assert.equal(
    createLocalEnvironment({ DUCTUS_WORKER_LOCAL_PASSWORD: own }).DUCTUS_WORKER_LOCAL_PASSWORD,
    own,
  );
  assert.throws(
    () => createLocalEnvironment({ DUCTUS_WORKER_LOCAL_PASSWORD: "short" }),
    /DUCTUS_WORKER_LOCAL_PASSWORD must be at least 16 characters/,
  );
});

test("local environment replaces the auth password placeholder from .env.example", () => {
  const env = createLocalEnvironment({
    AUTH_DATABASE_URL:
      "postgres://ductus_auth_local:%3CDUCTUS_AUTH_LOCAL_PASSWORD%3E@127.0.0.1:54329/ductura",
  });

  assert.notEqual(env.DUCTUS_AUTH_LOCAL_PASSWORD, "<DUCTUS_AUTH_LOCAL_PASSWORD>");
  assert.equal(
    new URL(env.AUTH_DATABASE_URL).password,
    encodeURIComponent(env.DUCTUS_AUTH_LOCAL_PASSWORD),
  );
});

test("local environment rejects non-local database URLs", () => {
  assert.throws(
    () =>
      createLocalEnvironment({
        APP_DATABASE_URL: "postgres://ductus_app_local:secret@db.example.test:5432/ductura",
      }),
    /APP_DATABASE_URL must use the local ductus database/,
  );
  assert.throws(
    () =>
      createLocalEnvironment({
        AUTH_DATABASE_URL: "postgres://ductus_auth_local:secret@db.example.test:5432/ductura",
      }),
    /AUTH_DATABASE_URL must use the local ductus database/,
  );
  assert.throws(
    () =>
      createLocalEnvironment({
        APP_DATABASE_URL: "postgres://ductus_app_local:wrong-password@127.0.0.1:54329/ductura",
      }),
    /APP_DATABASE_URL must use the local Compose app credentials/,
  );
});

test("local environment rejects a host override in the database URL query", () => {
  assert.throws(
    () =>
      createLocalEnvironment({
        APP_DATABASE_URL:
          "postgres://ductus_app_local:ductus-app-local-only@127.0.0.1:54329/ductura?host=db.example.com",
      }),
    /APP_DATABASE_URL must use the local ductus database/,
  );
  assert.throws(
    () =>
      createLocalEnvironment({
        AUTH_DATABASE_URL:
          "postgres://ductus_auth_local@127.0.0.1:54329/ductura?host=db.example.com",
      }),
    /AUTH_DATABASE_URL must use the local ductus database/,
  );
});

test("configured auth password must match the local auth URL", () => {
  assert.throws(
    () =>
      createLocalEnvironment({
        AUTH_DATABASE_URL: "postgres://ductus_auth_local:first-password@127.0.0.1:54329/ductura",
        DUCTUS_AUTH_LOCAL_PASSWORD: "second-password",
      }),
    /AUTH_DATABASE_URL and DUCTUS_AUTH_LOCAL_PASSWORD do not match/,
  );
});

test("auth password with a percent sign is rejected before setup", () => {
  const url = "postgres://ductus_auth_local@127.0.0.1:54329/ductura";
  const message = /must not contain a percent sign/;
  assert.throws(
    () =>
      createLocalEnvironment({
        AUTH_DATABASE_URL: url,
        DUCTUS_AUTH_LOCAL_PASSWORD: "%41%41%41%41%41%41%41%41",
      }),
    message,
  );
  assert.throws(
    () =>
      createLocalEnvironment({
        AUTH_DATABASE_URL: url,
        DUCTUS_AUTH_LOCAL_PASSWORD: "p@ss:w/rd#?%20 0123456789",
      }),
    message,
  );
  assert.throws(
    () =>
      createLocalEnvironment({
        AUTH_DATABASE_URL: `postgres://ductus_auth_local:${"abc%2541def" + "0123456789"}@127.0.0.1:54329/ductura`,
      }),
    message,
  );
  // The rejection never repeats the password.
  try {
    createLocalEnvironment({
      AUTH_DATABASE_URL: url,
      DUCTUS_AUTH_LOCAL_PASSWORD: "aaaaaaaa%41aaaaaaaa",
    });
    assert.fail("expected a rejection");
  } catch (error) {
    assert.doesNotMatch(error.message, /aaaaaaaa/);
  }
});

test("auth password with URL-special characters round-trips through the URL", () => {
  const password = "p@ss:w/rd#?& 0123456789";
  const env = createLocalEnvironment({ DUCTUS_AUTH_LOCAL_PASSWORD: password });
  assert.equal(decodeURIComponent(new URL(env.AUTH_DATABASE_URL).password), password);
});

test("one-command local run registers the evidence key and storage before the app, in order", async () => {
  const calls = [];
  const env = { marker: "same-environment" };
  let appEnv;
  const code = await runLocalLifecycle(
    env,
    async (script, receivedEnv) => {
      calls.push(script);
      if (script === "dev") appEnv = receivedEnv;
      else assert.equal(receivedEnv, env);
      return 0;
    },
    true,
    fakeNode(calls),
  );

  assert.equal(code, 0);
  assert.deepEqual(calls, [
    "stack:up",
    "db:migrate",
    "db:seed",
    "db/local/evidence-signing-key.mjs",
    "db/local/evidence-storage-domain.mjs",
    "db/local/demo-k3.mjs",
    "dev",
  ]);
  // The storage configuration reaches the app through its environment only.
  assert.equal(
    appEnv.EVIDENCE_STORAGE_DOMAINS,
    DOMAINS_LINE.slice("EVIDENCE_STORAGE_DOMAINS=".length),
  );
  assert.equal(appEnv.marker, "same-environment");
  assert.equal(env.EVIDENCE_STORAGE_DOMAINS, undefined);
});

test("CI preparation runs the same steps including evidence setup and omits only the app server", async () => {
  const calls = [];
  const code = await runLocalLifecycle(
    {},
    async (script) => {
      calls.push(script);
      return 0;
    },
    false,
    fakeNode(calls),
  );

  assert.equal(code, 0);
  assert.deepEqual(calls, [
    "stack:up",
    "db:migrate",
    "db:seed",
    "db/local/evidence-signing-key.mjs",
    "db/local/evidence-storage-domain.mjs",
  ]);
});

test("a second preparation run repeats the same steps and yields the same app environment", async () => {
  const seen = [];
  for (let run = 0; run < 2; run += 1) {
    await runLocalLifecycle(
      {},
      async (script, receivedEnv) => {
        if (script === "dev") seen.push(receivedEnv.EVIDENCE_STORAGE_DOMAINS);
        return 0;
      },
      true,
      fakeNode([]),
    );
  }
  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1]);
});

test("local preparation stops at the first failed step", async () => {
  const calls = [];
  const code = await runLocalLifecycle(
    {},
    async (script) => {
      calls.push(script);
      return script === "db:migrate" ? 1 : 0;
    },
    true,
    fakeNode(calls),
  );

  assert.equal(code, 1);
  assert.deepEqual(calls, ["stack:up", "db:migrate"]);
});

test("a failed evidence key or storage step stops before the app and returns its code", async () => {
  for (const [failing, code] of [
    ["db/local/evidence-signing-key.mjs", 3],
    ["db/local/evidence-storage-domain.mjs", 4],
  ]) {
    const calls = [];
    const result = await runLocalLifecycle(
      {},
      async (script) => {
        calls.push(script);
        return 0;
      },
      true,
      fakeNode(calls, { [failing]: { code, stdout: "" } }),
    );
    assert.equal(result, code);
    assert.ok(!calls.includes("dev"));
  }
});

test("a failed K-3 sample data step stops before the app and returns its code (#635)", async () => {
  const calls = [];
  const result = await runLocalLifecycle(
    {},
    async (script) => {
      calls.push(script);
      return 0;
    },
    true,
    fakeNode(calls, { "db/local/demo-k3.mjs": { code: 5, stdout: "" } }),
  );
  assert.equal(result, 5);
  assert.ok(calls.includes("db/local/demo-k3.mjs"));
  assert.ok(!calls.includes("dev"));
});

test("an unusable storage configuration line stops the local run instead of starting without storage", async () => {
  const calls = [];
  const result = await runLocalLifecycle(
    {},
    async (script) => {
      calls.push(script);
      return 0;
    },
    true,
    fakeNode(calls, {
      "db/local/evidence-storage-domain.mjs": { code: 0, stdout: "something else\n" },
    }),
  );
  assert.equal(result, 1);
  assert.ok(!calls.includes("dev"));
});

test("storage line parser accepts only one EVIDENCE_STORAGE_DOMAINS line with a domain", () => {
  assert.ok(parseStorageDomainsLine(`${DOMAINS_LINE}\r\n`));
  assert.equal(parseStorageDomainsLine(""), undefined);
  assert.equal(parseStorageDomainsLine(`${DOMAINS_LINE}\nextra`), undefined);
  assert.equal(parseStorageDomainsLine("EVIDENCE_STORAGE_DOMAINS={not json"), undefined);
  assert.equal(parseStorageDomainsLine('EVIDENCE_STORAGE_DOMAINS={"domains":[]}'), undefined);
});

test("local environment gives the evidence scripts local credentials and a seed outside the repository", () => {
  const env = createLocalEnvironment({});
  assert.equal(env.EVIDENCE_S3_LOCAL_KEY_ID, "ductus-local");
  assert.equal(env.EVIDENCE_S3_LOCAL_SECRET, "ductus-local-only");
  assert.ok(isAbsolute(env.DUCTUS_DEV_SIGNING_KEY_FILE));
  const root = fileURLToPath(new URL("../../", import.meta.url));
  assert.ok(!resolve(env.DUCTUS_DEV_SIGNING_KEY_FILE).startsWith(resolve(root)));
  // Stable across runs, so a second run finds the same seed (same key).
  assert.equal(
    createLocalEnvironment({}).DUCTUS_DEV_SIGNING_KEY_FILE,
    env.DUCTUS_DEV_SIGNING_KEY_FILE,
  );
  // An absolute operator path wins; a relative one is refused, never replaced.
  const own = resolve("/somewhere/own.seed");
  assert.equal(
    createLocalEnvironment({ DUCTUS_DEV_SIGNING_KEY_FILE: own }).DUCTUS_DEV_SIGNING_KEY_FILE,
    own,
  );
  assert.throws(
    () => createLocalEnvironment({ DUCTUS_DEV_SIGNING_KEY_FILE: "rel.seed" }),
    /absolute path/,
  );
});

test("local environment refuses a docker target that the database URL check cannot see (F-100)", () => {
  for (const name of ["DUCTUS_PSQL_CONTAINER", "DOCKER_HOST", "DOCKER_CONTEXT"]) {
    assert.throws(() => createLocalEnvironment({ [name]: "remote" }), new RegExp(name), name);
  }
  assert.doesNotThrow(() => createLocalEnvironment({ DOCKER_HOST: "" }));
});
test("local run children never receive a docker or compose steering variable (F-101)", () => {
  const env = createLocalEnvironment({
    COMPOSE_FILE: "elsewhere.yaml",
    COMPOSE_PROJECT_NAME: "x",
    COMPOSE_PROFILES: "p",
    COMPOSE_ENV_FILES: "e",
    DOCKER_CONFIG: "d",
    DOCKER_TLS_VERIFY: "1",
    DOCKER_CERT_PATH: "c",
    docker_buildkit: "1",
    PATH: "p",
    npm_execpath: "n",
  });
  assert.deepEqual(
    Object.keys(env).filter((name) => /^(?:DOCKER_|COMPOSE_)/i.test(name)),
    [],
  );
  assert.equal(env.PATH, "p");
  assert.equal(env.npm_execpath, "n");
});
