import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

// DAN-953: the PGDG install step gets one retry, that step only. The real
// step from ci.yml runs as GitHub runs it (bash --noprofile --norc -eo
// pipefail), with stub curl, gpg, sudo and sleep first on PATH. Stub sudo runs
// nothing; stub sleep only logs, so no real time passes.
// CI-SRV-PG-CACHE: on a cache hit the step installs the cached .deb files and
// nothing else; a failed hit falls back to the verified install, and a miss
// keeps only the .deb files its own install added.
const ROOT = resolve(import.meta.dirname, "../..");
const CI = readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8");
const NAME = "Instalacija PostgreSQL-a (PGDG)";
type Step = { name?: string; run?: string; env?: Record<string, string> };
const steps = (
  parse(CI) as { jobs: Record<string, { steps: Step[]; env: Record<string, string> }> }
).jobs;
const step = steps.database!.steps.find((each) => each.name === NAME)!;
const FINGERPRINT = step.env!.PGDG_KEY_FINGERPRINT!;
const PACKAGES = steps.database!.env.PGDG_PACKAGES!;

const dir = mkdtempSync(join(tmpdir(), "dan-953-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const osRelease = join(dir, "os-release");
writeFileSync(osRelease, "VERSION_CODENAME=noble\n");
const ARCHIVES = "/var/cache/apt/archives";
// A call is named curl, gpg, sleep, sudo-install, sudo-tee, apt-get-update or
// apt-get-install; FAIL_<name> sets how many of its first calls fail. A
// successful apt-get-install leaves fetched.deb in the archives, as apt does.
const STUB = [
  "#!/bin/sh",
  'n="$(basename "$0")"',
  'if [ "$n" = sudo ]; then n="sudo-$1"; [ "$1" = apt-get ] && n="apt-get-$2"; fi',
  'if [ "$n" = sudo-tee ]; then in="$(cat)"; echo "$n $* <$in>" >> "$LOG"; else echo "$n $*" >> "$LOG"; fi',
  'eval "fail=\\${FAIL_$(echo "$n" | tr - _):-0}"',
  '[ "$(grep -c "^$n " "$LOG")" -gt "$fail" ] || exit 1',
  '[ "$n" = gpg ] && echo "fpr:::::::::$FPR:"',
  '[ "$n" = apt-get-install ] && : > "$ARCHIVES/fetched.deb"',
  "exit 0",
  "",
].join("\n");
for (const name of ["curl", "gpg", "sudo", "sleep"]) {
  writeFileSync(join(dir, name), STUB);
  chmodSync(join(dir, name), 0o755);
}

type Options = { hit?: boolean; cached?: string[]; kept?: string[] };
const run = (
  fail: Record<string, number> = {},
  fpr = FINGERPRINT,
  { hit = false, cached = [], kept = [] }: Options = {},
) => {
  const home = mkdtempSync(join(dir, "run-"));
  const [log, archive, temp, debs, script] = [
    "log",
    "archives",
    "temp",
    ".cache/pgdg-debs",
    "step.sh",
  ].map((name) => join(home, name)) as [string, string, string, string, string];
  for (const each of [archive, temp]) mkdirSync(each, { recursive: true });
  writeFileSync(
    script,
    step
      .run!.replace("/etc/os-release", osRelease.replaceAll("\\", "/"))
      .replace(ARCHIVES, archive.replaceAll("\\", "/")),
  );
  writeFileSync(log, "");
  for (const deb of kept) writeFileSync(join(archive, deb), "");
  if (cached.length) mkdirSync(debs, { recursive: true });
  for (const deb of cached) writeFileSync(join(debs, deb), "");
  const env = Object.fromEntries([
    ["PATH", `${dir}:${process.env.PATH ?? ""}`],
    ["HOME", home],
    ["RUNNER_TEMP", temp],
    ["ARCHIVES", archive],
    ["PGDG_KEY_FINGERPRINT", FINGERPRINT],
    ["PGDG_PACKAGES", PACKAGES],
    ["PGDG_CACHE_HIT", hit ? "true" : ""],
    ["FPR", fpr],
    ["LOG", log],
    ...Object.entries(fail).map(([n, k]) => [`FAIL_${n.replaceAll("-", "_")}`, `${k}`]),
  ]);
  const { status } = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", script], {
    env,
  });
  const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
  const named = (name: string) => calls.filter((call) => call.startsWith(`${name} `));
  const saved = existsSync(debs) ? readdirSync(debs).sort() : [];
  return { status, calls, named, saved };
};

const COMMANDS = ["curl", "gpg", "sudo-install", "sudo-tee", "apt-get-update", "apt-get-install"];

describe("PGDG install step", () => {
  it.each(COMMANDS)("fails when %s fails in both attempts", (name) => {
    const { status, named } = run({ [name]: 2 });
    expect(status).not.toBe(0);
    expect(named(name)).toHaveLength(2);
    expect(named("sleep")).toEqual(["sleep 30"]);
  });

  it("stops an attempt at the first failure: a wrong key fingerprint never reaches apt-get", () => {
    const { status, named } = run({}, "0".repeat(40));
    expect(status).not.toBe(0);
    expect(named("gpg")).toHaveLength(2);
    expect([...named("sudo-install"), ...named("apt-get-update")]).toEqual([]);
  });

  it.each(COMMANDS)("passes when %s fails only in the first attempt", (name) => {
    const { status, named } = run({ [name]: 1 });
    expect(status).toBe(0);
    expect(named(name)).toHaveLength(2);
    expect(named("sleep")).toEqual(["sleep 30"]);
    expect(named("apt-get-install")).toHaveLength(name === "apt-get-install" ? 2 : 1);
  });

  it("the retry repeats the same install and the same source list", () => {
    const { named } = run({ "apt-get-install": 1 });
    const [first, second] = [named("sudo-install"), named("sudo-tee")];
    expect(first[0]).toBe(first[1]);
    expect(second[0]).toBe(second[1]);
    expect(second[0]).toContain("noble-pgdg main");
  });

  it("runs once and does not wait when nothing fails", () => {
    const { status, calls, named } = run();
    expect(status).toBe(0);
    expect(named("sleep")).toEqual([]);
    expect(calls.map((call) => call.split(" ")[0])).toEqual(COMMANDS);
  });

  it("installs the packages of the job and keeps the fetched files", () => {
    const { named } = run();
    expect(PACKAGES).toBe(
      "postgresql-17 postgresql-17-pgtap libtap-parser-sourcehandler-pgtap-perl",
    );
    expect(named("apt-get-install")).toEqual([
      `apt-get-install apt-get install -y -q --no-install-recommends -o APT::Keep-Downloaded-Packages=true ${PACKAGES}`,
    ]);
  });

  it("on a miss caches only the .deb files this install added", () => {
    const { status, saved } = run({}, FINGERPRINT, { kept: ["poppler.deb"] });
    expect(status).toBe(0);
    expect(saved).toEqual(["fetched.deb"]);
  });

  it("caches nothing when both attempts fail", () => {
    const { status, saved } = run({ "apt-get-install": 2 });
    expect(status).not.toBe(0);
    expect(saved).toEqual([]);
  });

  it("on a hit installs only the cached files: no key, no apt-get update, no wait", () => {
    const { status, calls } = run({}, FINGERPRINT, { hit: true, cached: ["a.deb", "b.deb"] });
    expect(status).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(
      /^apt-get-install apt-get install -y -q --no-install-recommends \S+\/\.cache\/pgdg-debs\/a\.deb \S+\/\.cache\/pgdg-debs\/b\.deb$/,
    );
  });

  it("a failed hit falls back to the verified install", () => {
    const { status, calls, named } = run({ "apt-get-install": 1 }, FINGERPRINT, {
      hit: true,
      cached: ["a.deb"],
    });
    expect(status).toBe(0);
    expect(calls.map((call) => call.split(" ")[0])).toEqual(["apt-get-install", ...COMMANDS]);
    expect(named("sleep")).toEqual([]);
  });

  it("an empty cache falls back to the verified install", () => {
    const { status, calls } = run({ "apt-get-install": 1 }, FINGERPRINT, { hit: true });
    expect(status).toBe(0);
    expect(calls[0]).toMatch(/pgdg-debs\/\*\.deb$/);
    expect(calls.slice(1).map((call) => call.split(" ")[0])).toEqual(COMMANDS);
  });

  it("the fallback after a failed hit still checks the key fingerprint", () => {
    const { status, named } = run({ "apt-get-install": 1 }, "0".repeat(40), {
      hit: true,
      cached: ["a.deb"],
    });
    expect(status).not.toBe(0);
    expect(named("gpg")).toHaveLength(2);
    expect([...named("sudo-install"), ...named("apt-get-update")]).toEqual([]);
    expect(named("apt-get-install")).toHaveLength(1);
  });

  it("retries no other step", () => {
    expect(step.run!.split(ARCHIVES)).toHaveLength(2);
    expect(step.run!.split("/etc/os-release")).toHaveLength(2);
    expect(CI.split("pgdg_install ||")).toHaveLength(2);
    expect(CI.split("sleep 30")).toHaveLength(2);
    expect(step.run).toContain("pgdg_install ||");
    expect(step.run).toContain("sleep 30");
    expect(CI).not.toMatch(/continue-on-error/);
  });
});
