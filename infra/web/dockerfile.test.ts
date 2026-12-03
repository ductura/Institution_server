// The image of the web process (DAN-893), read as text: what the CI smoke test
// (.github/workflows/ci.yml, job checks) cannot see without building. Each rule
// is checked on the real Dockerfile and on mutations of it that must fail.
// Since DAN-938-2 the stages are build, test-server and the final one; the
// rules of a runtime stage hold for both, and a mutation hits each of them.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_NODE_FLAGS } from "../../scripts/build/index.ts";
import { ROUTES } from "../../server/contracts/index.ts";
import { createFormReader, DECLARATION_FORMS_ROOT } from "../../server/http/statement/index.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const DOCKERFILE = readFileSync(resolve(import.meta.dirname, "Dockerfile"), "utf8");
const IGNORE = readFileSync(resolve(import.meta.dirname, "Dockerfile.dockerignore"), "utf8");
const CI = readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8");
const HEALTH = ROUTES.find((route) => route.id === "platform.health.get")!.path;
const CMD = ["node", ...SERVER_NODE_FLAGS, "dist/server.js"];
const PDF_WORKER_COPY = "--from=build /src/dist/pdf-import-worker.js dist/pdf-import-worker.js";
const WORKER_PROCESS_COPY = "--from=build /src/dist/worker.js dist/worker.js";
/** The image's working directory, against which the statement route resolves its forms. */
const WORKDIR = "/app";
/**
 * Every `<slug>/declaration` folder of versioned forms in the repository (SRV#1055):
 * a new institution's folder without its COPY in both runtime stages fails here.
 */
const FORM_FOLDERS = readdirSync(resolve(ROOT, DECLARATION_FORMS_ROOT), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `${DECLARATION_FORMS_ROOT}/${entry.name}/declaration`)
  .filter((folder) => existsSync(resolve(ROOT, folder)))
  .sort();
const FORM_COPIES = FORM_FOLDERS.map((folder) => `--from=build /src/${folder} ${folder}`);
const RUNTIME_COPIES = [
  "--from=build /src/dist/server.js dist/server.js",
  PDF_WORKER_COPY,
  WORKER_PROCESS_COPY,
  ...FORM_COPIES,
];
/** Instructions this Dockerfile may use; any other (SHELL, a misspelling) is refused. */
const KNOWN = new Set(
  "FROM WORKDIR RUN COPY ADD ENV EXPOSE USER HEALTHCHECK CMD ENTRYPOINT ARG ONBUILD LABEL".split(
    " ",
  ),
);
const NODE_MAJOR = readFileSync(resolve(ROOT, ".nvmrc"), "utf8").trim();
/**
 * The base of every stage (ZEL-SRV-CI-WEB-GHCR, CI 429 step B): the
 * digest-preserving GHCR copy that .github/workflows/base-images.yml makes,
 * never Docker Hub or another mirror. Each FROM is one copied target:tag@digest.
 */
const BASE_REPO = "ghcr.io/ductura/ci-base-node";
const COPIED = new Set(
  [
    ...readFileSync(resolve(ROOT, ".github/workflows/base-images.yml"), "utf8").matchAll(
      /^\s*target: (\S+)\r?\n\s*tag: (\S+)\r?\n\s*digest: (sha256:[0-9a-f]{64})\s*$/gm,
    ),
  ].map(([, target, tag, digest]) => `${target}:${tag}@${digest}`),
);
const ENV_ALLOWED = new Set(["HOST", "PORT"]);
/** The test server's mode (S-1H.7): only in its stage, and only these exact values. */
const TEST_MODE = new Map([
  ["NODE_ENV", "test"],
  ["DUCTURA_MODE", "test"],
]);
const STAGES = ["build", "test-server", undefined];

/** True when `args` is the JSON (exec) form of exactly `expected`. */
function sameJson(args: string, expected: readonly string[]): boolean {
  try {
    return JSON.stringify(JSON.parse(args)) === JSON.stringify(expected);
  } catch {
    return false;
  }
}

type Instruction = { op: string; args: string };

/** Instructions in order: CRLF and `\` continuations joined, comments dropped, op upper case.
 * Only space and tab separate the op, as for Docker; any other blank makes it unknown. */
function instructions(text: string): Instruction[] {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\\[ \t]*\n/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [op = "", args = ""] = line.split(/[ \t]+(.*)/s);
      return { op: op.toUpperCase(), args: args.trim() };
    });
}

type Stage = { name: string | undefined; body: Instruction[] };

/** The stages in order: the FROM name after AS (exact case) and the instructions after it. */
function stages(all: Instruction[]): Stage[] {
  const out: Stage[] = [];
  for (const instruction of all) {
    if (instruction.op === "FROM")
      out.push({ name: /\sAS\s+(\S+)$/i.exec(instruction.args)?.[1], body: [] });
    else out.at(-1)?.body.push(instruction);
  }
  return out;
}

/** Every NAME=value of the ENV instructions, in order. */
function assignments(body: Instruction[]): [string, string][] {
  return body
    .filter((i) => i.op === "ENV")
    .flatMap((i) =>
      [...i.args.matchAll(/(?:^|\s)([^\s=]+)=(\S*)/g)].map((m): [string, string] => [m[1]!, m[2]!]),
    );
}

/** The rules of a stage that runs the server (test-server and the final one). */
function runtimeProblems(body: Instruction[]): string[] {
  const out: string[] = [];
  const user = body
    .filter((i) => i.op === "USER")
    .at(-1)
    ?.args.split(":")[0];
  if (user === undefined || user === "root" || /^0+$/.test(user)) out.push("root");
  if (
    body
      .filter((i) => i.op === "WORKDIR")
      .map((i) => i.args)
      .join() !== WORKDIR
  )
    out.push("workdir");
  const copies = body.filter((i) => i.op === "COPY" || i.op === "ADD");
  const copied = new Set(copies.map((i) => `${i.op} ${i.args.replace(/\s+/g, " ")}`));
  if (FORM_COPIES.some((form) => !copied.has(`COPY ${form}`))) out.push("declaration forms");
  if (
    copies.length !== RUNTIME_COPIES.length ||
    copies.some(
      (i, index) => i.op !== "COPY" || i.args.replace(/\s+/g, " ") !== RUNTIME_COPIES[index],
    )
  ) {
    out.push("final copies more than the bundle");
  }
  if (body.some((i) => i.op === "RUN")) out.push("final runs a command");
  const health = body.filter((i) => i.op === "HEALTHCHECK");
  if (health.length !== 1 || !health[0]!.args.includes(`'${HEALTH}'`)) out.push("healthcheck");
  const cmd = body.filter((i) => i.op === "CMD" || i.op === "ENTRYPOINT");
  if (cmd.length !== 1 || cmd[0]!.op !== "CMD" || !sameJson(cmd[0]!.args, CMD)) out.push("cmd");
  return out;
}

/** Every rule the Dockerfile breaks; empty for a good one. */
function problems(text: string): string[] {
  const all = instructions(text);
  const out: string[] = [];
  const froms = all.filter((i) => i.op === "FROM");
  const staged = stages(all);
  // The final stage must stay last: it is the default target of `docker build`.
  if (JSON.stringify(staged.map((stage) => stage.name)) !== JSON.stringify(STAGES))
    out.push("stages");
  if (froms.some((i) => !/^\S+@sha256:[0-9a-f]{64}(\s+AS\s+\S+)?$/i.test(i.args)))
    out.push("digest");
  for (const stage of staged.slice(1)) out.push(...runtimeProblems(stage.body));
  if (all.some((i) => !KNOWN.has(i.op))) out.push("unknown instruction");
  // A parser directive (escape=) changes the continuation; a heredoc hides lines.
  if (/^#\s*\w+\s*=/m.test(text) || text.includes("<<")) out.push("unknown instruction");
  const major = new RegExp(`^\\S+:${NODE_MAJOR}\\.[0-9.]+-\\S+@`);
  if (froms.some((i) => !major.test(i.args))) out.push("node version");
  const image = (i: Instruction): string => i.args.split(/\s+/)[0] ?? "";
  if (froms.some((i) => !image(i).startsWith(`${BASE_REPO}:`) || !COPIED.has(image(i))))
    out.push("registry");
  if (all.some((i) => i.op === "ARG" || i.op === "ONBUILD")) out.push("build argument");
  if (all.some((i) => i.op === "ENV" && !i.args.includes("="))) out.push("environment");
  for (const stage of staged) {
    const test = stage.name === "test-server";
    const pairs = assignments(stage.body);
    const allowed = (name: string): boolean =>
      ENV_ALLOWED.has(name) || (test && TEST_MODE.has(name));
    if (pairs.some(([name]) => !allowed(name))) out.push("environment");
    if (test) {
      const wrong = pairs.some(
        ([name, value]) => TEST_MODE.has(name) && value !== TEST_MODE.get(name),
      );
      const missing = [...TEST_MODE.keys()].some((key) => !pairs.some(([name]) => name === key));
      if (wrong || missing) out.push("test mode");
    }
  }
  if (all.some((i) => i.op === "COPY" && /\.env\b/.test(i.args))) out.push("environment file");
  return [...new Set(out)];
}

describe("infra/web/Dockerfile", () => {
  const swap = (from: string, to: string): string => {
    expect(DOCKERFILE, from).toContain(from);
    return DOCKERFILE.replace(from, to);
  };
  const lastFrom = DOCKERFILE.lastIndexOf("\nFROM ");
  const testFrom = DOCKERFILE.indexOf("\nFROM ", DOCKERFILE.indexOf(" AS build"));
  /** The Dockerfile with `change` applied to one runtime stage only. */
  const inStage = (stage: "test-server" | "final", change: (body: string) => string): string => {
    const [start, end] = stage === "final" ? [lastFrom, DOCKERFILE.length] : [testFrom, lastFrom];
    const body = DOCKERFILE.slice(start, end);
    const changed = change(body);
    expect(changed, stage).not.toBe(body);
    return DOCKERFILE.slice(0, start) + changed + DOCKERFILE.slice(end);
  };
  const before = (line: string) => (body: string) =>
    body.replace("\nUSER node", `\n${line}\nUSER node`);
  const replace = (from: string, to: string) => (body: string) => body.replace(from, to);
  const inFinal = (line: string): string => inStage("final", before(line));
  /** A mutation of a runtime stage, checked on both. */
  const runtime: [string, (body: string) => string, string][] = [
    ["USER root", replace("USER node", "USER root"), "root"],
    ["user root, lower case", replace("USER node", "user root"), "root"],
    ["USER 0:0", replace("USER node", "USER 0:0"), "root"],
    ["USER 00", replace("USER node", "USER 00"), "root"],
    ["USER root:root after a tab", replace("USER node", "USER\troot:root"), "root"],
    ["no USER", replace("USER node\n", ""), "root"],
    ["root after node", (body) => `${body}USER root\n`, "root"],
    [
      "node_modules",
      before("COPY --from=build /src/node_modules node_modules"),
      "final copies more than the bundle",
    ],
    ["the whole context", before("COPY . ."), "final copies more than the bundle"],
    ["no PDF worker", replace(`COPY ${PDF_WORKER_COPY}`, ""), "final copies more than the bundle"],
    [
      "no worker process",
      replace(`COPY ${WORKER_PROCESS_COPY}`, ""),
      "final copies more than the bundle",
    ],
    [
      "ADD of the bundle",
      replace("COPY --from=build /src/dist", "ADD --from=build /src/dist"),
      "final copies more than the bundle",
    ],
    [
      "a copy from another stage",
      replace("COPY --from=build /src/dist", "COPY --from=test-server /src/dist"),
      "final copies more than the bundle",
    ],
    ["an install", before("RUN npm install --omit=dev"), "final runs a command"],
    ["another path", replace(`'${HEALTH}'`, "'/api/v1/live'"), "healthcheck"],
    ["HEALTHCHECK NONE", before("HEALTHCHECK NONE"), "healthcheck"],
    ["no node flags", replace('"--disallow-code-generation-from-strings", ', ""), "cmd"],
    ["ARG TOKEN", before("ARG TOKEN"), "build argument"],
    [
      "ENV SECRET",
      replace("ENV HOST=0.0.0.0", "ENV HOST=0.0.0.0 OIDC_CLIENT_SECRET=x"),
      "environment",
    ],
    ["legacy ENV form", before("ENV APP_DATABASE_URL postgres://x"), "environment"],
    ["an NBSP for the space", before("USER\u00A0root"), "unknown instruction"],
    ["a misspelt instruction", before("UZER root"), "unknown instruction"],
    ["COPY .env", before("COPY .env .env"), "environment file"],
    // SRV#1055: without the forms the statement route answers every save 409 form_outdated.
    ["no declaration forms", replace(`COPY ${FORM_COPIES[0]}\n`, ""), "declaration forms"],
    [
      "the forms at another path",
      replace(`COPY ${FORM_COPIES[0]}`, `COPY ${FORM_COPIES[0]!.replace(/ config\//, " forms/")}`),
      "declaration forms",
    ],
    [
      "an ADD of the forms",
      replace(`COPY ${FORM_COPIES[0]}`, `ADD ${FORM_COPIES[0]}`),
      "declaration forms",
    ],
    [
      "the whole config folder",
      before("COPY --from=build /src/config config"),
      "final copies more than the bundle",
    ],
    ["another working directory", replace("WORKDIR /app", "WORKDIR /srv"), "workdir"],
  ];

  it.each(
    runtime.flatMap(([name, change, problem]) =>
      (["test-server", "final"] as const).map(
        (stage): [string, "test-server" | "final", (body: string) => string, string] => [
          name,
          stage,
          change,
          problem,
        ],
      ),
    ),
  )("refuses %s in the %s stage", (_name, stage, change, problem) => {
    expect(problems(inStage(stage, change))).toContain(problem);
  });

  // S-1H.7 (DAN-938-2): the test mode only in its own stage, which is never the default target.
  it.each<[string, () => string, string]>([
    ["DUCTURA_MODE in the final stage", () => inFinal("ENV DUCTURA_MODE=test"), "environment"],
    ["NODE_ENV in the final stage", () => inFinal("ENV NODE_ENV=test"), "environment"],
    [
      "DUCTURA_MODE among other keys of the final stage",
      () =>
        inStage(
          "final",
          replace("ENV HOST=0.0.0.0 PORT=4000", "ENV HOST=0.0.0.0 DUCTURA_MODE=test PORT=4000"),
        ),
      "environment",
    ],
    [
      "the mode in the build stage",
      () => swap("RUN pnpm build", "ENV DUCTURA_MODE=test\nRUN pnpm build"),
      "environment",
    ],
    [
      "test-server as the last stage",
      () =>
        DOCKERFILE.slice(0, testFrom) +
        DOCKERFILE.slice(lastFrom) +
        DOCKERFILE.slice(testFrom, lastFrom),
      "stages",
    ],
    [
      "no test-server stage",
      () => DOCKERFILE.slice(0, testFrom) + DOCKERFILE.slice(lastFrom),
      "stages",
    ],
    ["another name", () => swap(" AS test-server", " AS Test-Server"), "stages"],
    [
      "a name on the final stage",
      () =>
        `${DOCKERFILE.slice(0, lastFrom)}${DOCKERFILE.slice(lastFrom).replace("trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0\n", "trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS web\n")}`,
      "stages",
    ],
    ["four stages", () => `${DOCKERFILE}${DOCKERFILE.slice(lastFrom)}`, "stages"],
    ["DUCTURA_MODE Test", () => swap("DUCTURA_MODE=test", "DUCTURA_MODE=Test"), "test mode"],
    ["DUCTURA_MODE quoted", () => swap("DUCTURA_MODE=test", 'DUCTURA_MODE="test"'), "test mode"],
    ["NODE_ENV production", () => swap("NODE_ENV=test", "NODE_ENV=production"), "test mode"],
    ["no DUCTURA_MODE", () => swap(" DUCTURA_MODE=test", ""), "test mode"],
    ["no NODE_ENV", () => swap(" NODE_ENV=test", ""), "test mode"],
    [
      "NODE_ENV test, then production",
      () => inStage("test-server", before("ENV NODE_ENV=production")),
      "test mode",
    ],
    [
      "legacy ENV DUCTURA_MODE test",
      () => inStage("test-server", before("ENV DUCTURA_MODE test")),
      "environment",
    ],
    [
      "test-server without digest",
      () => swap(/@sha256:af02\w+ AS test-server/.exec(DOCKERFILE)![0], " AS test-server"),
      "digest",
    ],
  ])("refuses %s", (_name, mutate, problem) => {
    expect(problems(mutate())).toContain(problem);
  });

  it.each<[string, () => string, string]>([
    ["a stage without digest", () => swap("-slim@sha256:af02", "-slim@sha256:af0"), "digest"],
    ["a tag only", () => DOCKERFILE.replace(/@sha256:[0-9a-f]+ AS build/, " AS build"), "digest"],
    ["one stage", () => DOCKERFILE.slice(lastFrom), "stages"],
    [
      "a CRLF continued ENV",
      () => inFinal("ENV PORT=1 \\\n  APP_DATABASE_URL=x").replace(/\n/g, "\r\n"),
      "environment",
    ],
    ["an escape directive", () => `# escape=\`\n${DOCKERFILE}`, "unknown instruction"],
    ["a heredoc", () => inFinal("RUN <<EOF\nEOF"), "unknown instruction"],
    ["another Node major", () => DOCKERFILE.replaceAll("node:24.", "node:22."), "node version"],
    [
      "the final stage from mirror.gcr.io",
      () =>
        DOCKERFILE.slice(0, lastFrom) +
        DOCKERFILE.slice(lastFrom).replace(`${BASE_REPO}:`, "mirror.gcr.io/library/node:"),
      "registry",
    ],
    [
      "the build stage from Docker Hub",
      () => DOCKERFILE.replace(`FROM ${BASE_REPO}:`, "FROM docker.io/library/node:"),
      "registry",
    ],
    [
      "a lookalike repository",
      () => DOCKERFILE.replace(`FROM ${BASE_REPO}:`, `FROM ${BASE_REPO}-x:`),
      "registry",
    ],
    [
      "another owner",
      () => DOCKERFILE.replace(`FROM ${BASE_REPO}:`, "FROM ghcr.io/someone/ci-base-node:"),
      "registry",
    ],
    [
      "a digest the copy does not hold",
      () => DOCKERFILE.replace("@sha256:af02", "@sha256:bf02"),
      "registry",
    ],
    [
      "a tag the copy does not carry",
      () => DOCKERFILE.replace("ci-base-node:24.22.3-", "ci-base-node:24.22.4-"),
      "registry",
    ],
  ])("refuses %s", (_name, mutate, problem) => {
    expect(problems(mutate())).toContain(problem);
  });

  it("every stage is the node copy of base-images.yml", () => {
    expect(COPIED).toContain(
      `${BASE_REPO}:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0`,
    );
    const froms = instructions(DOCKERFILE).filter((i) => i.op === "FROM");
    expect(froms).toHaveLength(3);
    for (const from of froms) expect(COPIED).toContain(from.args.split(/\s+/)[0]);
  });

  it("the real Dockerfile keeps every rule, also with CRLF line ends", () => {
    expect(problems(DOCKERFILE)).toEqual([]);
    expect(problems(DOCKERFILE.replace(/\n/g, "\r\n"))).toEqual([]);
  });

  it("copies every versioned declaration form folder, the demo institution's among them", () => {
    expect(FORM_FOLDERS).toContain(`${DECLARATION_FORMS_ROOT}/demo-fakultet/declaration`);
    for (const stage of stages(instructions(DOCKERFILE)).slice(1)) {
      const args = stage.body.filter((i) => i.op === "COPY").map((i) => i.args);
      expect(args).toEqual(expect.arrayContaining(FORM_COPIES));
    }
  });

  // SRV#1055: lay the files out as the runtime stages' COPY lines do, under a
  // stand-in for /app, and read the form there as the route does in the image.
  it("the statement route finds the demo form in the image layout, at the local path", async () => {
    const app = mkdtempSync(join(tmpdir(), "ductura-image-"));
    try {
      const final = stages(instructions(DOCKERFILE)).at(-1)!;
      for (const copy of final.body.filter((i) => i.op === "COPY")) {
        const [, from = "", to = ""] = /^--from=build \/src\/(\S+) (\S+)$/.exec(copy.args) ?? [];
        expect(from, copy.args).not.toBe("");
        if (from.startsWith("dist/")) continue;
        cpSync(resolve(ROOT, from), resolve(app, to), { recursive: true });
      }
      const inImage = await createFormReader(resolve(app, DECLARATION_FORMS_ROOT))("demo-fakultet");
      const local = await createFormReader(resolve(ROOT, DECLARATION_FORMS_ROOT))("demo-fakultet");
      expect(inImage).not.toBeNull();
      expect(inImage).toEqual(local);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  });

  it("CI expects every form file in both images", () => {
    const files = FORM_FOLDERS.flatMap((folder) =>
      readdirSync(resolve(ROOT, folder)).map((name) => `${WORKDIR}/${folder}/${name}`),
    );
    expect(files.length).toBeGreaterThan(0);
    const listings = [...CI.matchAll(/--entrypoint find \S+ \/app \| sort .*= "([^"]*)" \]/g)];
    expect(listings).toHaveLength(2);
    for (const [, listing = ""] of listings) {
      const paths = listing.trim().split(" ");
      for (const file of files) expect(paths, file).toContain(file);
    }
  });

  it("the build context leaves out local state and every .env", () => {
    const lines = IGNORE.split("\n").filter((line) => line !== "" && !line.startsWith("#"));
    expect(lines).toEqual(expect.arrayContaining([".git", "**/node_modules", "dist", ".stack"]));
    expect(lines.some((line) => line.startsWith("!"))).toBe(false);
    // QA of ecdf88c: every name that starts with .env, at any depth, not only .env and .env.*.
    const ignored = (path: string): boolean => lines.some((line) => matchesGlob(path, line));
    for (const path of [
      ".env",
      ".envrc",
      ".env-secrets",
      ".env.local",
      "server/.env",
      "a/b/.envrc",
    ]) {
      expect(ignored(path), path).toBe(true);
    }
    for (const path of ["server/config/environment.ts", "package.json", "server/server.ts"]) {
      expect(ignored(path), path).toBe(false);
    }
  });

  // A separate step: its own container, port and trap, so the image of the
  // web process is checked exactly as before (DAN-938-2).
  it("CI builds the test server image in the job checks and checks its environment", () => {
    const checks = CI.slice(CI.indexOf("\n  checks:\n"), CI.indexOf("\n  database:\n"));
    const web = checks.slice(
      checks.indexOf("- name: Slika web procesa (DAN-893)"),
      checks.indexOf("- name: Slika testnog servera (DAN-938)"),
    );
    const step = checks.slice(checks.indexOf("- name: Slika testnog servera (DAN-938)"));
    expect(web).toContain("docker build -f infra/web/Dockerfile -t ductura-web:ci .");
    expect(web).not.toContain("--target");
    expect(step).toContain("docker build -f infra/web/Dockerfile --target test-server");
    expect(step).toContain('"DUCTURA_MODE=test", "HOST=0.0.0.0", "NODE_ENV=test", "PORT=4000"');
    expect(step).toContain("= healthy ]");
    expect(step).toContain("docker inspect -f '{{.State.ExitCode}}' ductura-test-server)\" = 0 ]");
    // ZEL-CI-SRV: once per run, on the leg provjere of checks; no other condition.
    expect(step).toContain("\n        if: matrix.leg == 'provjere'\n");
    expect(step.replaceAll("\n        if: matrix.leg == 'provjere'\n", "\n")).not.toMatch(
      /\n {8}if:|continue-on-error|\|\| true|set \+e/,
    );
  });

  it("CI builds the image and smoke tests it in the job checks, which ci-ok requires", () => {
    const checks = CI.slice(CI.indexOf("\n  checks:\n"), CI.indexOf("\n  database:\n"));
    const step = checks.slice(checks.indexOf("- name: Slika web procesa (DAN-893)"));
    expect(step).toContain("docker build -f infra/web/Dockerfile");
    expect(step).toContain("docker run -d");
    expect(step).toContain("= healthy ]");
    expect(step).toContain(`curl -fsS "http://127.0.0.1:4000${HEALTH}"`);
    // ZEL-CI-SRV: once per run, on the leg provjere of checks; no other condition.
    expect(step).toContain("\n        if: matrix.leg == 'provjere'\n");
    expect(step.replaceAll("\n        if: matrix.leg == 'provjere'\n", "\n")).not.toMatch(
      /\n {8}if:|continue-on-error|\|\| true|set \+e/,
    );
  });
});
