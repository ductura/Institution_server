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
    healthCheckPath: string;
    envVars: EnvVar[];
  }[];
  databases: { name: string; region: string; databaseName: string; postgresMajorVersion: string }[];
};
const blueprint = parse(read("render.yaml")) as Blueprint;
const WEB = "ductura-institution-server";
/** POGON-BACKUP-RASPORED: the nightly backup, held by infra/backup/render-cron.test.ts. */
const BACKUP = "ductura-institution-backup";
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
    // The web service and the backup cron job, nothing else.
    expect(blueprint.services.map((s) => [s.type, s.name])).toEqual([
      ["web", WEB],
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

  it("puts the databases in the service's region, on the PostgreSQL major of CI", () => {
    const ci = read(".github/workflows/ci.yml").match(/postgresql\/(\d+)\/bin/u)?.[1];
    expect(blueprint.databases.map((d) => d.databaseName)).toEqual(["ductura", "ductus_logs"]);
    for (const database of blueprint.databases) {
      expect(database.region).toBe(service.region);
      expect(database.postgresMajorVersion).toBe(ci);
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
