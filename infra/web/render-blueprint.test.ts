// deploy-postavke (Ductus#2028): render.yaml, the Render Blueprint of this
// server, held to the code and to docs/DEPLOY.md. The variables are read from
// the source that uses them (the pools of server/database/registry.ts, the
// login of server/external/srce-auth/config.ts), not imported, so the test
// crosses no area boundary. Nothing here talks to Render.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = join(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

type EnvVar = { key: string; sync?: boolean; value?: unknown; [other: string]: unknown };
type Blueprint = {
  services: {
    type: string;
    name: string;
    runtime: string;
    region: string;
    dockerfilePath: string;
    dockerContext: string;
    healthCheckPath?: string;
    autoDeployTrigger?: string;
    dockerCommand?: string;
    envVars: EnvVar[];
  }[];
  databases?: unknown;
};
const blueprint = parse(read("render.yaml")) as Blueprint;
const WEB = "ductura-institution-server";
/** POGON-BACKUP-RASPORED: the nightly backup, held by infra/backup/render-cron.test.ts. */
const BACKUP = "ductura-institution-backup";
/** POGON-RENDER-WORKER: the worker process as its own service, from the same image. */
const WORKER = "ductura-institution-worker";
const service = blueprint.services.find((s) => s.name === WEB)!;
const keys = service.envVars.map((v) => v.key);

/** Every name in `pattern`'s first group, in the order found. */
const namesIn = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]!);
// The worker process has its own login (F4-PM2-R01B, D-71, D-102): the web service of this
// Blueprint never gets it, and the test below holds that.
const WORKER_VARIABLE = "WORKER_DATABASE_URL";
// PIL-PRIJAVA-PROBLEMA-SRV: the retention login (ductus_retention) is the worker process's too.
const RETENTION_VARIABLE = "RETENTION_DATABASE_URL";
const POOL_VARIABLES = namesIn(
  read("server/database/registry.ts"),
  /variable: "([A-Z_]+)"/gu,
).filter((name) => name !== WORKER_VARIABLE && name !== RETENTION_VARIABLE);
// The login's variables that loadAuthConfig requires (required() and url()).
const LOGIN_REQUIRED = [
  ...new Set(
    namesIn(read("server/external/srce-auth/config.ts"), /(?:required|url)\(env, "([A-Z_]+)"\)/gu),
  ),
];

describe("render.yaml", () => {
  it("is one Docker web service of the production stage of infra/web/Dockerfile", () => {
    // The web service, the worker process and the backup cron job, nothing else.
    expect(blueprint.services.map((s) => [s.type, s.name])).toEqual([
      ["web", WEB],
      ["worker", WORKER],
      ["cron", BACKUP],
    ]);
    expect(service).toMatchObject({
      type: "web",
      runtime: "docker",
      dockerfilePath: "./infra/web/Dockerfile",
      dockerContext: ".",
      healthCheckPath: "/api/v1/health",
    });
    // No target: the last stage is production; the test-server stage never goes to Render (D-09).
    expect(Object.keys(service)).not.toContain("dockerTarget");
    expect(read("server/contracts/routes/platform.ts")).toContain('path: "/api/v1/health"');
  });

  it("names every variable without a value: each is entered in Render, none is in the repository", () => {
    for (const variable of service.envVars) {
      expect(variable).toEqual({ key: variable.key, sync: false });
    }
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("names every database pool and every variable the AAI@EduHr login requires", () => {
    expect(POOL_VARIABLES).toEqual([
      "APP_DATABASE_URL",
      "AUTH_DATABASE_URL",
      "LOGS_DATABASE_URL",
      // DAN-843-2: the reader login of the logs database, for the operator's read.
      "LOGS_READER_DATABASE_URL",
      "LEGAL_DATABASE_URL",
    ]);
    expect(LOGIN_REQUIRED).toEqual(
      expect.arrayContaining(["DUCTUS_AUTH_PROVIDER", "OIDC_ISSUER", "OIDC_CLIENT_SECRET"]),
    );
    for (const name of [...POOL_VARIABLES, ...LOGIN_REQUIRED, "APP_ORIGIN"]) {
      expect(keys).toContain(name);
    }
  });

  // Render deploys a new service on every push when the field is left out, before its migrations.
  it("deploys no service by a push, and docs/DEPLOY.md gives the order by hand", () => {
    expect(blueprint.services.map((s) => [s.name, s.autoDeployTrigger])).toEqual([
      [WEB, "off"],
      [WORKER, "off"],
      [BACKUP, "off"],
    ]);
    // The deprecated field of the same meaning would only blur which one holds.
    for (const s of blueprint.services) expect(Object.keys(s)).not.toContain("autoDeploy");
    const [, after = ""] = read("docs/DEPLOY.md").split("\n## Objava na produkciju\n");
    const [section = ""] = after.split("\n## ");
    const order = ["`pnpm release:migrate`", "**Manual Deploy**", "`/api/v1/ready`"].map((step) =>
      section.indexOf(step),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("keeps the image's CMD for the web service", () => {
    expect(Object.keys(service)).not.toContain("dockerCommand");
  });

  it("gives the web service no login of the worker process", () => {
    expect(read("server/database/registry.ts")).toContain(`variable: "${WORKER_VARIABLE}"`);
    expect(keys).not.toContain(WORKER_VARIABLE);
    expect(keys).not.toContain("WORKER_EVIDENCE_DOMAIN_ID");
  });

  it("gives the web service no login of the retention jobs", () => {
    expect(read("server/database/registry.ts")).toContain(`variable: "${RETENTION_VARIABLE}"`);
    expect(keys).not.toContain(RETENTION_VARIABLE);
  });

  it("never sets a switch of local work, tests or the fake provider", () => {
    for (const name of [
      "NODE_ENV",
      "DUCTURA_MODE",
      // STG-PRIJAVA: the production Blueprint is never staging; staging is set by hand.
      "DUCTURA_DEPLOYMENT",
      "DUCTUS_DEV_SIGNING_KEY_FILE",
      "HOST",
      "PORT",
    ]) {
      expect(keys).not.toContain(name);
    }
  });

  // POGON-NEON-PRIPREMA: the databases are on Neon (owner decision, 18. 12. 2026.).
  it("makes no database on Render and links no variable to one", () => {
    expect(Object.keys(blueprint)).toEqual(["services"]);
    expect(read("render.yaml")).not.toMatch(/fromDatabase|connectionString/u);
  });

  it("has the databases described in the service's city, on the PostgreSQL major of CI", () => {
    const ci = read(".github/workflows/ci.yml").match(/postgresql\/(\d+)\/bin/u)?.[1];
    expect(service.region).toBe("frankfurt");
    const doc = read("docs/DEPLOY.md");
    // Neon's name of AWS Frankfurt; a project's region cannot be changed later.
    const [, neon = ""] = doc.split("\n## Baza na Neonu\n");
    expect(neon).toContain("`aws-eu-central-1`");
    expect(neon).toContain(`PostgreSQL **${ci}**`);
    for (const name of ["ductura", "ductus_legal", "ductus_logs"]) {
      expect(neon).toContain(`\`${name}\``);
    }
  });

  it("names the KMS signer and the evidence storage variables, by name only (PRODUKCIJA-INFRA)", () => {
    const kms = read("server/settings/kms.ts");
    const kmsNames = namesIn(kms, /^const (?:PROVIDER|KEY_ID|REGION) = "([A-Z_]+)";/gmu);
    expect(kmsNames).toEqual(["DUCTUS_KMS_PROVIDER", "DUCTUS_KMS_KEY_ID", "DUCTUS_KMS_REGION"]);
    // The SDK client of the signer takes its key from the default chain (evidence-deps.ts).
    expect(read("server/http/evidence-deps.ts")).toContain(
      "new KMSClient({ region: settings.region })",
    );
    const storage = read("server/external/storage/evidence-storage-config.ts");
    expect(storage).toContain('export const EVIDENCE_STORAGE_DOMAINS = "EVIDENCE_STORAGE_DOMAINS"');
    const credentialPattern = /^EVIDENCE_S3_[A-Z0-9_]{1,64}$/u;
    expect(storage).toContain("const CREDENTIAL_VAR = /^EVIDENCE_S3_[A-Z0-9_]{1,64}$/;");
    const s3 = keys.filter((name) => name.startsWith("EVIDENCE_S3_"));
    expect(s3.length).toBeGreaterThanOrEqual(2);
    for (const name of s3) expect(name).toMatch(credentialPattern);
    for (const name of [
      ...kmsNames,
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "EVIDENCE_STORAGE_DOMAINS",
    ]) {
      expect(keys).toContain(name);
    }
  });

  it("is described in docs/DEPLOY.md, every variable by name", () => {
    const doc = read("docs/DEPLOY.md");
    for (const name of keys) expect(doc).toContain(`\`${name}\``);
  });
});

// POGON-RENDER-WORKER: the API and the background jobs on separate CPU.
describe("the worker service of render.yaml", () => {
  const worker = blueprint.services.find((s) => s.name === WORKER)!;
  const workerKeys = worker.envVars.map((v) => v.key);
  const composition = read("server/http/worker-composition.ts");
  /** The exec-form CMD of the image's final stage, the web process. */
  const imageCmd = [...read("infra/web/Dockerfile").matchAll(/^CMD (\[.*\])$/gmu)].at(-1)![1]!;
  const webCommand = JSON.parse(imageCmd) as string[];

  it("is a background worker from the same image and stage as the web service", () => {
    expect(worker).toMatchObject({
      type: "worker",
      runtime: "docker",
      region: service.region,
      dockerfilePath: service.dockerfilePath,
      dockerContext: service.dockerContext,
    });
    // No target: the production stage, never the test server (D-09); a worker serves no route.
    expect(Object.keys(worker)).not.toContain("dockerTarget");
    expect(Object.keys(worker)).not.toContain("healthCheckPath");
  });

  it("starts dist/worker.js with the node flags of the web process, nothing else", () => {
    expect(webCommand.at(-1)).toBe("dist/server.js");
    expect(worker.dockerCommand).toBe([...webCommand.slice(0, -1), "dist/worker.js"].join(" "));
    // The image carries the worker's bundle, which the build makes from server/worker-main.ts.
    expect(read("infra/web/Dockerfile")).toContain(
      "COPY --from=build /src/dist/worker.js dist/worker.js",
    );
    expect(read("scripts/build/server.ts")).toContain("worker-main.ts");
  });

  it("names every variable without a value: each is entered in Render, none is in the repository", () => {
    for (const variable of worker.envVars) {
      expect(variable).toEqual({ key: variable.key, sync: false });
    }
    expect(new Set(workerKeys).size).toBe(workerKeys.length);
  });

  it("names every variable the worker process reads, the required ones first", () => {
    // workerEnvironmentProblems refuses the start without these two; originProblems checks APP_ORIGIN.
    expect(composition).toContain("const url = env.WORKER_DATABASE_URL;");
    expect(composition).toContain('WORKER_EVIDENCE_DOMAIN_VARIABLE = "WORKER_EVIDENCE_DOMAIN_ID"');
    expect(workerKeys.slice(0, 3)).toEqual([
      "WORKER_DATABASE_URL",
      "WORKER_EVIDENCE_DOMAIN_ID",
      "APP_ORIGIN",
    ]);
    // Every variable the composition names (WORKER_*, the retention login) is on the service.
    const named = namesIn(composition, /_VARIABLE = "([A-Z_]+)"/gu);
    expect(named).toEqual(expect.arrayContaining([RETENTION_VARIABLE, "WORKER_ANCHOR_WITNESSES"]));
    for (const name of named) expect(workerKeys).toContain(name);
    expect(composition).toContain("env.LOGS_READER_DATABASE_URL");
    expect(workerKeys).toContain("LOGS_READER_DATABASE_URL");
    // The signer and the storage, the same names as on the web service.
    for (const name of keys.filter(
      (key) =>
        key.startsWith("DUCTUS_KMS_") || key.startsWith("EVIDENCE_") || key.startsWith("AWS_"),
    )) {
      expect(workerKeys).toContain(name);
    }
  });

  it("gets no login or secret only the web process uses", () => {
    for (const name of [
      "APP_DATABASE_URL",
      "AUTH_DATABASE_URL",
      "LOGS_DATABASE_URL",
      "LEGAL_DATABASE_URL",
      "DUCTUS_AUTH_PROVIDER",
      "OIDC_CLIENT_SECRET",
      "DUCTURA_PROVISIONING_TOKEN",
      "TRUSTED_PROXIES",
    ]) {
      expect(workerKeys).not.toContain(name);
    }
    for (const name of LOGIN_REQUIRED) expect(workerKeys).not.toContain(name);
  });

  it("never sets a switch of local work, tests or the fake provider", () => {
    for (const name of [
      "NODE_ENV",
      "DUCTURA_MODE",
      "DUCTURA_DEPLOYMENT",
      "DUCTUS_DEV_SIGNING_KEY_FILE",
      "HOST",
      "PORT",
    ]) {
      expect(workerKeys).not.toContain(name);
    }
  });

  it("is described in docs/DEPLOY.md, every variable by name", () => {
    const doc = read("docs/DEPLOY.md");
    expect(doc).toContain(`\`${WORKER}\``);
    for (const name of workerKeys) expect(doc).toContain(`\`${name}\``);
  });
});
