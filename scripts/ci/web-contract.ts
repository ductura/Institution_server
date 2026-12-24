// Stops a pull request whose contract the web on its main does not accept.
// Usage: node scripts/ci/web-contract.ts (CI's tested PR merge, fetch-depth 2)
//
// The web checks every answer against its own closed schemas, so a new field,
// which contracts:breaking allows, turns a working answer into a refused one.
// The comparison is the web's (scripts/server-contract-diff.mjs there). It ran
// only in the web's CI, so srv#1997 was merged and failed somebody else's PR.
//
// Only a break this pull request adds stops it: the same comparison runs for
// the base. A web that cannot be read or compared never does; it is a warning.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SPEC = "openapi/v1.json";
const WEB = "https://github.com/ductura/Institution_front_web_chrome.git";
const WEB_SCRIPT = "scripts/server-contract-diff.mjs";
/** What the web's comparison reads: itself, the extract and the code that names operations. */
const WEB_FILES = [
  "/scripts/*.mjs",
  "/src/client/migration-contracts.generated.json",
  ...["src", "packages"].flatMap((dir) =>
    ["ts", "tsx", "js", "mjs", "cjs"].map((ext) => `/${dir}/**/*.${ext}`),
  ),
];
const MAX_BUFFER = 256 * 1024 * 1024;
const TIMEOUT = 60_000;

export type Outcome = { readonly code: 0 | 1; readonly lines: readonly string[] };

/** The breaks in a report of the web's comparison; throws when it is not a finished report. */
export function breaksOf(report: string): string[] {
  const lines = report.split(/\r?\n/u);
  const breaks = lines.filter((line) => line.startsWith("FAIL ")).map((line) => line.slice(5));
  const result = lines.findLast((line) => line.startsWith("result: ")) ?? "";
  const count = /^result: (?:PASS(?: \(\d+ drift\))?|FAIL \((\d+)\))$/u.exec(result);
  if (count === null || Number(count[1] ?? 0) !== breaks.length)
    throw new Error("usporedba weba nije dala potpun izvještaj");
  return breaks;
}

/** A GitHub annotation; the message keeps its lines and cannot start another command. */
function annotation(level: "error" | "warning", title: string, message: string): string {
  const text = message.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return `::${level} title=${title}::${text}`;
}

/** Decides from the two contracts; `web` gives the commit of the web and its report on a contract. */
export function decide(
  before: string,
  after: string,
  web: () => { readonly commit: string; readonly report: (spec: string) => string },
): Outcome {
  if (before === after) return { code: 0, lines: [`web-contract: ${SPEC} se ne mijenja`] };
  try {
    const { commit, report } = web();
    const known = new Set(breaksOf(report(before)));
    const all = breaksOf(report(after));
    const added = all.filter((entry) => !known.has(entry));
    const lines = [
      `web-contract: web na commitu ${commit}`,
      `web-contract: novih lomova ${added.length}, otprije na mainu ${all.length - added.length}`,
    ];
    if (added.length === 0) return { code: 0, lines };
    const fix =
      "Web ovo na svojem mainu odbija. Najprije u webu prihvati novi oblik (src/client/migration-contracts.generated.json) i spoji taj PR, zatim ponovno pokreni ovaj posao.";
    lines.push(annotation("error", "Web ne prihvaća ovaj ugovor", [...added, fix].join("\n")));
    return { code: 1, lines };
  } catch (error) {
    const why = `Web nije uspoređen, pa ovaj PR nije provjeren prema webu i nije zaustavljen: ${error instanceof Error ? error.message : String(error)}`;
    return { code: 0, lines: [annotation("warning", "Ugovor nije provjeren prema webu", why)] };
  }
}

function run(cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const out = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    timeout: TIMEOUT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (out.error) throw new Error(`${args[0] ?? cmd}: ${out.error.message}`);
  if (out.status !== 0)
    throw new Error(`${args[0] ?? cmd}: ${out.stderr.trim().split("\n").at(-1) ?? "pad"}`);
  return out.stdout;
}

/** Fetches the web's main as anyone may read it (no token, no configuration) into `dir`; its commit. */
export function fetchWeb(dir: string, url = WEB): string {
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    ["GIT_CONFIG_NOSYSTEM"]: "1",
    ["GIT_TERMINAL_PROMPT"]: "0",
    // The CA and the proxy of a machine that needs them; neither is a secret of the job.
    ...(process.env.HTTPS_PROXY && { ["HTTPS_PROXY"]: process.env.HTTPS_PROXY }),
    ...(process.env.GIT_SSL_CAINFO && { ["GIT_SSL_CAINFO"]: process.env.GIT_SSL_CAINFO }),
  };
  const git = (...args: string[]) => run("git", args, dir, env);
  git("init", "--quiet", ".");
  git("fetch", "--quiet", "--depth=1", "--filter=blob:none", url, "main");
  const commit = git("rev-parse", "FETCH_HEAD").trim();
  git("remote", "add", "origin", url);
  git("sparse-checkout", "set", "--no-cone", ...WEB_FILES);
  git("-c", "advice.detachedHead=false", "checkout", "--quiet", commit);
  return commit;
}

/**
 * Runs the web's comparison on a contract. Its code is not of this repository:
 * it gets no environment variable of the job, reads only `web` and the
 * contract, and can neither write nor start another program.
 */
export function webReport(web: string, spec: string): string {
  const dir = mkdtempSync(join(tmpdir(), "web-contract-spec-"));
  try {
    const file = join(dir, "v1.json");
    writeFileSync(file, spec);
    const out = spawnSync(
      process.execPath,
      ["--permission", `--allow-fs-read=${web}`, `--allow-fs-read=${dir}`, WEB_SCRIPT, file],
      { cwd: web, env: {}, encoding: "utf8", maxBuffer: MAX_BUFFER, timeout: TIMEOUT },
    );
    // 1 is a report with breaks; anything else is no report.
    if (out.error || (out.status !== 0 && out.status !== 1))
      throw new Error(`usporedba weba nije završila (${out.error?.message ?? String(out.status)})`);
    return out.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // The base included in the tested merge; not readable means a failed step, not a pass.
  const parents = run("git", ["show", "-s", "--format=%P", "HEAD"], ".", process.env);
  if (parents.trim().split(/\s+/u).length !== 2) throw new Error("web-contract: nije spoj PR-a");
  const before = run("git", ["cat-file", "blob", `HEAD^1:${SPEC}`], ".", process.env);
  const dir = mkdtempSync(join(tmpdir(), "web-contract-"));
  try {
    const { code, lines } = decide(before, readFileSync(SPEC, "utf8"), () => ({
      commit: fetchWeb(dir),
      report: (spec) => webReport(dir, spec),
    }));
    for (const line of lines) console.log(line);
    process.exitCode = code;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
