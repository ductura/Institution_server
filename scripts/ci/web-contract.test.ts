import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";

import { breaksOf, checkFence, decide, fetchWeb, webReport } from "./web-contract.ts";

const PASS = "server-contract-diff: server API 1.451.0\nresult: PASS\n";
// The web's report (its commit 919b4e37) on openapi/v1.json before and after srv#1997 (c89d16f9).
const GRADES = [
  "student.work-grade.get: the web does not accept the response 200 at /properties/grade/properties/rubricVersion: unknown field",
  "teacher.work-grade.get: the web does not accept the response 200 at /properties/current/properties/rubricVersion: unknown field",
  "teacher.work-grade.put: the web does not accept the response 200 at /properties/current/properties/rubricVersion: unknown field",
];
const reportOf = (breaks: readonly string[]) =>
  [
    "server-contract-diff: server API 1.452.0, web extract 863 operation(s)",
    ...breaks.map((entry) => `FAIL ${entry}`),
    "DRIFT work.x.get: /description",
    breaks.length === 0 ? "result: PASS (1 drift)" : `result: FAIL (${String(breaks.length)})`,
    "",
  ].join("\n");
const decideWith = (before: string, after: string) =>
  decide("before", "after", () => ({
    commit: "c".repeat(40),
    report: (spec) => (spec === "before" ? before : after),
  }));

describe("decide", () => {
  it("stops srv#1997, whose grades the web refused", () => {
    const { code, lines } = decideWith(PASS, reportOf(GRADES));
    expect(code).toBe(1);
    const error = lines.find((line) => line.startsWith("::error"));
    for (const entry of GRADES) expect(error).toContain(entry);
    expect(error).toContain("Najprije u webu prihvati novi oblik");
    expect(lines.join("\n")).toContain("c".repeat(40));
  });

  it("lets a pull request pass that adds nothing to the breaks on main", () => {
    expect(decideWith(reportOf(GRADES), reportOf(GRADES)).code).toBe(0);
    expect(decideWith(reportOf(GRADES), reportOf([])).code).toBe(0);
    expect(decideWith(PASS, PASS).code).toBe(0);
  });

  it("names only the added break beside an old one", () => {
    const { code, lines } = decideWith(reportOf([GRADES[0]!]), reportOf(GRADES.slice(0, 2)));
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain(GRADES[1]);
    expect(lines.join("\n")).not.toContain(GRADES[0]);
  });

  it("only warns of another break of a route that is broken on main", () => {
    const { code, lines } = decideWith(reportOf(["a.b.get: first"]), reportOf(["a.b.get: second"]));
    expect(code).toBe(0);
    expect(lines.at(-1)).toMatch(/^::warning title=Ruta koju web .*::a\.b\.get: second$/u);
  });

  it("does not read the web when the contract is the same", () => {
    const web = vi.fn();
    expect(decide("same", "same", web).code).toBe(0);
    expect(web).not.toHaveBeenCalled();
  });

  it.each([
    [
      "unreachable web",
      () =>
        decide("a", "b", () => {
          throw new Error("no\nroute");
        }),
    ],
    ["report without a result", () => decideWith("FAIL a.b.get: x\n", PASS)],
    ["report that lost a line", () => decideWith(`FAIL a.b.get: x\nresult: FAIL (2)\n`, PASS)],
    ["empty report", () => decideWith("", "")],
  ])("passes with one clear warning for an %s", (_, run) => {
    const { code, lines } = run();
    expect(code).toBe(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^::warning title=Ugovor nije provjeren prema webu::[^\n]+$/u);
    expect(lines[0]).toContain("nije zaustavljen");
  });

  it("stops a contract that breaks the comparison itself", () => {
    const { code, lines } = decideWith(PASS, "FAIL a.b.get: x\n");
    expect(code).toBe(1);
    expect(lines).toEqual([expect.stringMatching(/^::error title=Web ne može usporediti/u)]);
  });

  it("keeps a line of the web from being a command of its own", () => {
    const { lines } = decideWith(PASS, reportOf(["a.b.get: x%0A::error::y"]));
    expect(lines.find((line) => line.startsWith("::error"))).toContain("x%250A::error::y");
  });
});

describe("breaksOf", () => {
  it("reads the breaks of a finished report", () => {
    expect(breaksOf(PASS)).toEqual([]);
    expect(breaksOf(reportOf(GRADES))).toEqual(GRADES);
  });
});

/** The fence needs Linux and root (or sudo with no password). CI has both and never leaves these out. */
const fenced = (() => {
  if (process.env.CI) return true;
  try {
    checkFence();
    return true;
  } catch {
    return false;
  }
})();

describe.runIf(fenced)("the web's code", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "web-contract-test-")));
  chmodSync(root, 0o755);
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const put = (dir: string, file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };

  it("is read from its main at the commit that is reported", () => {
    const source = join(root, "source");
    mkdirSync(source);
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], {
        cwd: source,
        encoding: "utf8",
      }).trim();
    put(source, "scripts/server-contract-diff.mjs", 'console.log("result: PASS");\n');
    put(source, "src/client/a.ts", "export {};\n");
    put(source, "docs/big.md", "not needed\n");
    symlinkSync("/etc/passwd", join(source, "scripts/link.mjs"));
    git("init", "--quiet", "-b", "main", ".");
    git("add", ".");
    git("commit", "--quiet", "-m", "one");
    const web = join(root, "web");
    mkdirSync(web);
    expect(fetchWeb(web, `file://${source}`)).toBe(git("rev-parse", "main"));
    expect(readFileSync(join(web, "src/client/a.ts"), "utf8")).toBe("export {};\n");
    expect(() => readFileSync(join(web, "docs/big.md"))).toThrow();
    expect(readFileSync(join(web, "scripts/link.mjs"), "utf8")).toBe("/etc/passwd");
    expect(webReport(web, "{}")).toBe("result: PASS\n");
    expect(() => fetchWeb(join(root, "web"), `file://${join(root, "none")}`)).toThrow();
  });

  it("gets the contract and nothing else of the job", () => {
    const web = join(root, "hostile");
    const secret = join(root, "secret");
    writeFileSync(secret, "s");
    vi.stubEnv("WEB_CONTRACT_SECRET", "s");
    const attempt = (name: string, code: string) =>
      `try { ${code}; console.log("${name} open"); } catch { console.log("${name} closed"); }\n`;
    put(
      web,
      "scripts/server-contract-diff.mjs",
      `import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { Worker } from "node:worker_threads";
import { networkInterfaces } from "node:os";
import { connect } from "node:net";
console.log("contract", readFileSync(process.argv[2], "utf8"));
console.log("env", Object.keys(process.env).length);
console.log("user", process.getuid(), process.getgroups().filter((id) => id !== 65534).length);
console.log("alone", process.ppid, Object.keys(networkInterfaces()).length);
const reach = (path) => new Promise((done) => connect(path).on("connect", () => done("open")).on("error", (e) => done(e.code)));
console.log("socket", await reach(${JSON.stringify(join("/run", readdirSync("/run")[0] ?? "none"))}));
${attempt("fence", "process.kill(1, 0)")}
${attempt("job process", `process.kill(${String(process.pid)}, 0)`)}
${attempt("job debugger", `process._debugProcess(${String(process.pid)})`)}
${attempt("read", `readFileSync(${JSON.stringify(secret)})`)}
${attempt("write", 'writeFileSync("x", "")')}
${attempt("program", 'execFileSync("/bin/true")')}
${attempt("worker", 'new Worker("", { eval: true })')}`,
    );
    try {
      expect(webReport(web, "{}").trim().split("\n")).toEqual([
        "contract {}",
        "env 0",
        "user 65534 0",
        "alone 1 0",
        "socket ENOENT",
        "fence closed",
        "job process closed",
        "job debugger closed",
        "read closed",
        "write closed",
        "program closed",
        "worker closed",
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is stopped at its time also when it ignores the signals", () => {
    const web = join(root, "endless");
    const code = 'process.on("SIGTERM", () => {});\nsetInterval(() => {}, 1000);\n';
    put(web, "scripts/server-contract-diff.mjs", code);
    const start = Date.now();
    expect(() => webReport(web, "{}", 1)).toThrow(/nije završila/);
    expect(Date.now() - start).toBeLessThan(4000);
  });

  it("is no report when it crashes", () => {
    const web = join(root, "crash");
    put(web, "scripts/server-contract-diff.mjs", "process.exit(2);\n");
    expect(() => webReport(web, "{}")).toThrow(/nije završila \(2\)/);
  });
});

it("runs in CI on every pull request, drafts too, with no secret", () => {
  const ci = parse(
    readFileSync(resolve(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8"),
  ) as {
    jobs: { checks: { permissions?: unknown; steps: { run?: string; if?: string }[] } };
    permissions: unknown;
  };
  const step = ci.jobs.checks.steps.filter((s) => s.run?.includes("web-contract"));
  expect(step).toEqual([
    {
      name: "Web prihvaća ugovor",
      if: "github.event_name == 'pull_request' && matrix.leg == 'provjere'",
      run: "node scripts/ci/web-contract.ts",
    },
  ]);
  expect(ci.permissions).toEqual({ contents: "read" });
  expect(ci.jobs.checks.permissions).toBeUndefined();
});
