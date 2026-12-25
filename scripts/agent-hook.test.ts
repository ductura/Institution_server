import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The hook runs as its own process, as Claude Code starts it.
const SCRIPT = fileURLToPath(new URL("./agent-hook.ts", import.meta.url));
const SETTINGS = new URL("../.claude/settings.json", import.meta.url);

// The names Claude Code uses, which are not camelCase.
const named = <Value>(name: string, value: Value) => Object.fromEntries([[name, value]]);

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agent hook "));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(name: string, text: string): string {
  const file = join(root, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

function run(mode: string, input: string): string {
  const result = spawnSync(process.execPath, [SCRIPT, mode], {
    input,
    encoding: "utf8",
    env: { ...process.env, ...named("CLAUDE_PROJECT_DIR", root) },
  });
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("");
  return result.stdout;
}

const read = (file: string, range: Record<string, number> = {}) =>
  run("read", JSON.stringify(named("tool_input", { ...named("file_path", file), ...range })));

const usage = (tokens: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    type: "assistant",
    message: { usage: named("cache_read_input_tokens", tokens) },
    ...extra,
  });

const budget = (...lines: string[]) =>
  run("budget", JSON.stringify(named("transcript_path", write("t.jsonl", lines.join("\n")))));

describe("read", () => {
  it("turns down a whole large document and lists its headings", () => {
    const file = write("a.md", `# One\n\`\`\`\n# code\n\`\`\`\n## Two\n${"x".repeat(16_000)}`);
    const { hookSpecificOutput } = JSON.parse(read(file)) as {
      hookSpecificOutput: Record<string, string>;
    };
    expect(hookSpecificOutput.permissionDecision).toBe("deny");
    expect(hookSpecificOutput.permissionDecisionReason).toMatch(/1: # One\n5: ## Two$/);
    expect(read(file, { offset: 5, limit: 20 })).toBe("");
  });

  it("has a higher limit for other files and none for pictures", () => {
    expect(read(write("a.ts", "x".repeat(64_001)))).toContain("offset and limit");
    expect(read(write("b.ts", "x".repeat(64_000)))).toBe("");
    expect(read(write("c.png", "x".repeat(64_001)))).toBe("");
  });

  it("turns down the lockfile even with a range", () => {
    expect(read(write("pnpm-lock.yaml", "x"), { limit: 5 })).toContain("generated");
  });

  it("leaves protected files and files outside the project alone", () => {
    expect(read(write("secrets/a.md", "x".repeat(64_001)))).toBe("");
    expect(read(write(".env.local", "x".repeat(64_001)))).toBe("");
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    writeFileSync(join(outside, "a.md"), "x".repeat(64_001));
    expect(read(join(outside, "a.md"))).toBe("");
    rmSync(outside, { recursive: true, force: true });
  });
});

describe("budget", () => {
  it("reminds from 150k tokens of the last call in the main session", () => {
    expect(budget(usage(150_000), usage(5_000, { isSidechain: true }))).toContain("150k tokens");
    expect(budget(usage(200_000), usage(149_999))).toBe("");
  });

  it("is quiet after the session was compacted", () => {
    const compacted = JSON.stringify({ type: "system", subtype: "compact_boundary" });
    expect(budget(usage(200_000), compacted)).toBe("");
  });
});

it("never stops the work on a broken input", () => {
  expect(run("read", "not json")).toBe("");
  expect(read("missing.md")).toBe("");
  expect(run("budget", "{}")).toBe("");
  expect(run("other", "{}")).toBe("");
});

it("is what the settings run", () => {
  const { hooks } = JSON.parse(readFileSync(SETTINGS, "utf8")) as { hooks: unknown };
  const command = (mode: string) => ({
    type: "command",
    command: "node",
    args: ["${CLAUDE_PROJECT_DIR}/scripts/agent-hook.ts", mode],
    timeout: 10,
  });
  expect(hooks).toMatchObject({
    ...named("PreToolUse", [{ matcher: "Read", hooks: [command("read")] }]),
    ...named("UserPromptSubmit", [{ hooks: [command("budget")] }]),
  });
});
