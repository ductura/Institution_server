// POGON-BACKUP-RASPORED: the nightly backup cron job of both Render
// Blueprints, held to the backup command and to docs/pogon/backup.md. The
// variables come from the code that reads them, not from a copied list.
// Nothing here talks to Render.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { DATABASES } from "../../scripts/db/index.ts";
import { urlEnvOf } from "../../scripts/operations/backup/index.ts";
import { AGE_RECIPIENT_ENV, S3_OFFSITE_ENV } from "../../server/backup/index.ts";

const ROOT = join(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

type Service = {
  type: string;
  name: string;
  envVars: { key: string; [other: string]: unknown }[];
  [other: string]: unknown;
};
type Blueprint = { services: Service[]; databases?: { region: string }[] };

const production = parse(read("render.yaml")) as Blueprint;
const staging = parse(read("render.staging.yaml")) as Blueprint;
const cronOf = (blueprint: Blueprint) => blueprint.services.filter((s) => s.type === "cron");
const [cron] = cronOf(production);
const [stagingCron] = cronOf(staging);

/** Every variable a run with --require-offsite needs, and the two optional S3 ones. */
const EXPECTED = [
  AGE_RECIPIENT_ENV,
  ...DATABASES.map((db) => urlEnvOf(db.name)),
  ...Object.values(S3_OFFSITE_ENV),
];

describe("the backup cron job of render.yaml", () => {
  it("is one Docker cron job of infra/backup/Dockerfile, nightly, in the databases' region", () => {
    expect(cronOf(production)).toHaveLength(1);
    expect(cron).toMatchObject({
      name: "ductura-institution-backup",
      runtime: "docker",
      region: "frankfurt",
      schedule: "15 2 * * *",
      dockerfilePath: "./infra/backup/Dockerfile",
      dockerContext: ".",
    });
    // Production has its databases on Neon in the same city (infra/web/render-blueprint.test.ts).
    expect(production.databases).toBeUndefined();
    expect(cron?.region).toBe(production.services.find((s) => s.type === "web")?.region);
    expect(staging.databases).toHaveLength(2);
    for (const database of staging.databases ?? []) expect(database.region).toBe(cron?.region);
    // The image's own CMD runs it; no command here could drop --require-offsite.
    expect(Object.keys(cron ?? {})).not.toContain("dockerCommand");
    expect(Object.keys(cron ?? {})).not.toContain("disk");
  });

  it("names exactly the variables of the backup, each without a value", () => {
    for (const variable of cron?.envVars ?? []) {
      expect(variable).toEqual({ key: variable.key, sync: false });
    }
    expect((cron?.envVars ?? []).map((v) => v.key)).toEqual(EXPECTED);
    expect(EXPECTED).toEqual(
      expect.arrayContaining([
        "DUCTURA_BACKUP_AGE_RECIPIENT",
        "DUCTURA_BACKUP_URL_MAIN",
        "DUCTURA_BACKUP_URL_LOGS",
        "DUCTURA_BACKUP_URL_LEGAL",
        "DUCTURA_BACKUP_S3_RETENTION_DAYS",
      ]),
    );
  });

  it("gives the job no login or key of the web service", () => {
    const web = production.services.find((s) => s.type === "web");
    const webKeys = new Set((web?.envVars ?? []).map((v) => v.key));
    for (const variable of cron?.envVars ?? []) expect(webKeys.has(variable.key)).toBe(false);
  });

  it("is described in docs/pogon/backup.md, every variable by name", () => {
    const doc = read("docs/pogon/backup.md");
    expect(doc).toContain("render.yaml");
    for (const { key } of cron?.envVars ?? []) expect(doc).toContain(`\`${key}\``);
  });
});

describe("the backup cron job of render.staging.yaml", () => {
  it("is the production job from main, its own name, never deployed by a push", () => {
    expect(cronOf(staging)).toHaveLength(1);
    const { name, branch, ...job } = stagingCron ?? ({} as Service);
    const { name: productionName, ...productionJob } = cron ?? ({} as Service);
    expect(job).toEqual(productionJob);
    expect(name).toBe("ductura-institution-backup-staging");
    expect(name).not.toBe(productionName);
    expect(branch).toBe("main");
    expect([job["autoDeployTrigger"], productionJob["autoDeployTrigger"]]).toEqual(["off", "off"]);
  });
});
