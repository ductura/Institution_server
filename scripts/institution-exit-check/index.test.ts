import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import {
  checkInstitutionExitManifestV1,
  INSTITUTION_EXIT_CLASS_COUNT,
  type InstitutionExitManifestV1,
} from "../../server/contracts/institution-exit/index.ts";

// Invented P02 layout. Copy only the CLI to the temporary directory, as a recipient would.
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const line = JSON.stringify({ source: "test.example", row: { note: "Čamac" } }) + "\n";
const text = line.repeat(2000);
let root: string;
let folder: string;
let data: string;
let manifest: InstitutionExitManifestV1;
let expected: string;

async function save() {
  const json = JSON.stringify(manifest, null, 2) + "\n";
  await writeFile(join(folder, "manifest.json"), json);
  await writeFile(join(folder, "manifest.json.sha256"), digest(json) + "\n");
  return digest(json);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "exit-check-"));
  await copyFile(resolve("scripts/institution-exit-check/index.ts"), join(root, "index.ts"));
  folder = join(root, "private-example");
  data = join(folder, "data");
  await mkdir(data, { recursive: true });
  const files = [];
  for (let n = 1; n <= INSTITUTION_EXIT_CLASS_COUNT; n++) {
    const path = "data/class-" + String(n).padStart(2, "0") + ".jsonl";
    const content = n === 1 ? text : "";
    await writeFile(join(folder, path), content);
    files.push({
      path,
      dataClass: n,
      byteLength: Buffer.byteLength(content),
      rowCount: n === 1 ? 2000 : 0,
      sha256: digest(content),
    });
  }
  manifest = {
    manifestSchema: "ductura-institution-exit-v1",
    exitId: "00000000-0000-4000-8000-000000000001",
    institutionId: "00000000-0000-4000-8000-000000000002",
    writtenRequestRef: "EXAMPLE-001",
    recipientLabel: "IZMIŠLJENO",
    startedBy: "operator",
    generatedAt: "2026-12-01T10:00:00.000Z",
    deletesNothing: true,
    files,
  };
  expect(checkInstitutionExitManifestV1(manifest).ok).toBe(true);
  expected = await save();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function run(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["index.ts", ...args], {
    cwd: root,
    env: {},
    encoding: "utf8",
    timeout: 5000,
  });
  return { status, stdout, stderr };
}
const rejected = { status: 1, stdout: "", stderr: "INVALID\n" };

it("checks all classes as a separate process, including empty files and multiple buffers", () => {
  expect(run(folder, expected)).toEqual({ status: 0, stdout: "OK\n", stderr: "" });
});
it("requires a separately supplied manifest digest even when both local copies agree", async () => {
  expect(run(folder)).toEqual({
    status: 2,
    stdout: "",
    stderr: "USAGE: node index.ts DIRECTORY MANIFEST_SHA256\n",
  });
  manifest.recipientLabel = "OTHER";
  await save();
  expect(run(folder, expected)).toEqual(rejected);
});
it("rejects a one-byte change with the same length and line count", async () => {
  await writeFile(join(data, "class-01.jsonl"), text.replace("mac", "mad"));
  expect(run(folder, expected)).toEqual(rejected);
});
it("rejects a damaged sidecar", async () => {
  await writeFile(join(folder, "manifest.json.sha256"), "0".repeat(64) + "\n");
  expect(run(folder, expected)).toEqual(rejected);
});
it.each(["extra", "missing", "root", "symlink"])(
  "refuses an unexpected layout: %s",
  async (problem) => {
    const path = join(data, "class-30.jsonl");
    if (problem === "extra") await writeFile(join(data, "other.jsonl"), "");
    if (problem === "root") await writeFile(join(folder, "other"), "");
    if (problem === "missing" || problem === "symlink") await rm(path);
    if (problem === "symlink") await symlink("class-29.jsonl", path);
    expect(run(folder, expected)).toEqual(rejected);
  },
);
it.each([{ rowCount: 1 }, { byteLength: 1 }, { path: "../example" }, { dataClass: 2 }])(
  "checks metadata even for a matching manifest digest: %j",
  async (change) => {
    Object.assign(manifest.files[0]!, change);
    expect(run(folder, await save())).toEqual(rejected);
  },
);

it("reports only a status for unreadable manifest JSON", async () => {
  const invalid = "{private-example";
  const hash = digest(invalid);
  await writeFile(join(folder, "manifest.json"), invalid);
  await writeFile(join(folder, "manifest.json.sha256"), hash + "\n");
  expect(run(folder, hash)).toEqual(rejected);
});

it("rejects a link in place of the package directory", async () => {
  const link = join(root, "link");
  await symlink(folder, link, "dir");
  expect(run(link, expected)).toEqual(rejected);
});

it("rejects an extended ISO year even when the manifest digest matches", async () => {
  manifest.generatedAt = "+010000-01-01T00:00:00.000Z";
  expect(checkInstitutionExitManifestV1(manifest).ok).toBe(false);
  expect(run(folder, await save())).toEqual(rejected);
});
