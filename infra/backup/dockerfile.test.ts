// POGON-BACKUP-RASPORED: the image of the scheduled backup (a Render cron
// job), read as text, and its CMD run locally. The image installs the
// dependencies as infra/web/Dockerfile does, runs the TypeScript sources
// unbundled, installs the PostgreSQL client of the databases' major and age,
// holds no secret and always requires the offsite copy.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { REQUIRE_OFFSITE_ARG } from "../../scripts/operations/backup/index.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");
const DOCKERFILE = read("infra/backup/Dockerfile");
const IGNORE = read("infra/backup/Dockerfile.dockerignore");
const WEB = read("infra/web/Dockerfile");
const ENTRY = "scripts/operations/backup/backup.ts";

type Instruction = { op: string; args: string };

/** Instructions in order: `\` continuations joined, comments dropped, op upper case. */
function instructions(text: string): Instruction[] {
  return text
    .replace(/\r\n?/gu, "\n")
    .replace(/\\[ \t]*\n/gu, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [op = "", args = ""] = line.split(/[ \t]+(.*)/su);
      return { op: op.toUpperCase(), args: args.trim() };
    });
}

/** The instructions of each stage, split at FROM. */
function stages(text: string): Instruction[][] {
  const result: Instruction[][] = [];
  for (const instruction of instructions(text)) {
    if (instruction.op === "FROM") result.push([]);
    result.at(-1)?.push(instruction);
  }
  return result;
}

const GHCR_NODE = /^ghcr\.io\/ductura\/ci-base-node:([\w.-]+@sha256:[0-9a-f]{64})$/u;
const base = (stage: Instruction[]) => GHCR_NODE.exec(stage[0]?.args.split(/\s+/u)[0] ?? "")?.[1];
const ops = (stage: Instruction[], op: string) =>
  stage.filter((i) => i.op === op).map((i) => i.args);

describe("infra/backup/Dockerfile", () => {
  const all = instructions(DOCKERFILE);
  const [install = [], run = []] = stages(DOCKERFILE);
  const webBuild = stages(WEB)[0] ?? [];

  it("has an install stage and a run stage on the GHCR base of infra/web/Dockerfile", () => {
    expect(stages(DOCKERFILE)).toHaveLength(2);
    const web = base(webBuild);
    expect(web).toBeDefined();
    expect(base(install)).toBe(web);
    expect(base(run)).toBe(web);
  });

  it("installs the dependencies exactly as the build stage of infra/web/Dockerfile", () => {
    const webInstall = webBuild.slice(
      1,
      webBuild.findIndex((i) => i.args.startsWith("pnpm install")) + 1,
    );
    expect(webInstall.length).toBeGreaterThan(0);
    // WORKDIR and every instruction up to the install, in the same order.
    expect(install.slice(1)).toEqual(webInstall);
    expect(all.some((i) => i.op === "ADD")).toBe(false);
  });

  it("copies the installed dependencies and the sources, and builds nothing", () => {
    expect(ops(run, "COPY")).toEqual([
      "--from=install /src/node_modules node_modules",
      "package.json package.json",
      "server server",
      "scripts scripts",
    ]);
    expect(all.some((i) => i.args.includes("pnpm build") || i.args.includes("esbuild"))).toBe(
      false,
    );
  });

  it("installs the PostgreSQL 17 client and age, and fails the build on another major", () => {
    const apt = ops(run, "RUN").find((args) => args.includes("apt-get install")) ?? "";
    expect(apt).toContain("postgresql-client-17");
    expect(apt).toMatch(/\bage\b/u);
    expect(apt).toContain("/usr/lib/postgresql/17/bin/pg_dump --version | grep -Eq");
    expect(apt).toContain("17\\.");
    // The major of the managed databases in both blueprints.
    for (const blueprint of ["render.yaml", "render.staging.yaml"]) {
      const majors = [...read(blueprint).matchAll(/postgresMajorVersion: "(\d+)"/gu)].map(
        (m) => m[1],
      );
      expect(majors.length, blueprint).toBeGreaterThan(0);
      expect(new Set(majors), blueprint).toEqual(new Set(["17"]));
    }
  });

  it("sets only the run folder and the tools of major 17, and names no secret", () => {
    const env = all
      .filter((i) => i.op === "ENV")
      .flatMap((i) => i.args.split(/\s+/u))
      .sort();
    expect(env).toEqual([
      "DUCTURA_BACKUP_DIR=/tmp/ductura-backup",
      "DUCTURA_PG_BIN_DIR=/usr/lib/postgresql/17/bin",
    ]);
    expect(all.some((i) => i.op === "ARG")).toBe(false);
    const text = all.map((i) => i.args).join("\n");
    for (const word of ["DATABASE_URL", "AGE_RECIPIENT", "S3_", "SECRET", ".env"]) {
      expect(text, word).not.toContain(word);
    }
  });

  it("runs the backup as an unprivileged user and always requires the offsite copy", () => {
    expect(ops(run, "USER")).toEqual(["node"]);
    const cmd = ops(run, "CMD").at(-1) ?? "";
    expect(JSON.parse(cmd)).toEqual(["node", ENTRY, REQUIRE_OFFSITE_ARG]);
  });

  it("runs only the backup command: unconfigured, the CMD refuses with one line and exit 2", () => {
    // Every other command in the imported folders guards its main by its own
    // file; any of them running would print more. No setting at all, so the
    // run stops before it opens a database or a tool.
    const [, ...args] = JSON.parse(ops(run, "CMD").at(-1) ?? "[]") as string[];
    const env = Object.fromEntries(
      ["PATH", "SYSTEMROOT"].flatMap((name) => {
        const value = process.env[name];
        return value === undefined ? [] : [[name, value]];
      }),
    );
    const result = spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: "utf8" });
    expect(result.status).toBe(2);
    const lines = `${result.stdout}\n${result.stderr}`
      .split("\n")
      .filter((line) => line.trim() !== "");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^backup refused: /u);
  });

  it("keeps every .env, the tests and local state out of the build context", () => {
    const lines = IGNORE.split("\n").map((line) => line.trim());
    for (const entry of ["**/.env*", "**/*.test.ts", "**/node_modules", ".git"]) {
      expect(lines).toContain(entry);
    }
  });
});
