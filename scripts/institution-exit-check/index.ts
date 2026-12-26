// R-156. A recipient can copy this one file outside the repository. No server, npm
// dependencies, or output derived from the package or its paths.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import { join, resolve } from "node:path";

const DIGEST = /^[0-9a-f]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CLASSES = 30;
const EXPECTED = Array.from(
  { length: CLASSES },
  (_, i) => `class-${String(i + 1).padStart(2, "0")}.jsonl`,
);

function exact(value: unknown, fields: string[]): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}

function label(value: unknown): boolean {
  return typeof value === "string" && value.length > 0 && value.length <= 120;
}

// The P02 writer produces a narrower layout than the general v1 contract:
// exactly one JSONL per class in ascending order, no binary attachments.
function filesOf(manifest: unknown): unknown[] | null {
  if (
    !exact(manifest, [
      "manifestSchema",
      "exitId",
      "institutionId",
      "writtenRequestRef",
      "recipientLabel",
      "startedBy",
      "generatedAt",
      "deletesNothing",
      "files",
    ]) ||
    manifest.manifestSchema !== "ductura-institution-exit-v1" ||
    manifest.startedBy !== "operator" ||
    manifest.deletesNothing !== true ||
    typeof manifest.exitId !== "string" ||
    !UUID.test(manifest.exitId) ||
    typeof manifest.institutionId !== "string" ||
    !UUID.test(manifest.institutionId) ||
    !label(manifest.writtenRequestRef) ||
    !label(manifest.recipientLabel) ||
    typeof manifest.generatedAt !== "string" ||
    !/^[0-9]{4}-/u.test(manifest.generatedAt) ||
    new Date(manifest.generatedAt).toISOString() !== manifest.generatedAt ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== CLASSES
  )
    return null;
  return manifest.files;
}

async function containsOnly(directory: string, names: string[]): Promise<boolean> {
  if (!(await lstat(directory)).isDirectory()) return false;
  const left = new Set(names);
  for await (const entry of await opendir(directory)) {
    if (
      !left.delete(entry.name) ||
      (entry.name === "data" ? !entry.isDirectory() : !entry.isFile())
    )
      return false;
  }
  return left.size === 0;
}

async function readFileParts(
  path: string,
  limit: number,
  consume: (bytes: Buffer) => void,
): Promise<boolean> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) return false;
    const buffer = Buffer.alloc(65536);
    let read = 0;
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) return read === stat.size;
      read += bytesRead;
      if (read > limit) return false;
      consume(buffer.subarray(0, bytesRead));
    }
  } finally {
    await file.close();
  }
}

async function small(path: string, limit: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  if (!(await readFileParts(path, limit, (part) => parts.push(Buffer.from(part)))))
    throw new Error();
  return Buffer.concat(parts);
}

async function matches(
  directory: string,
  number: number,
  name: string,
  file: unknown,
): Promise<boolean> {
  if (
    !exact(file, ["path", "dataClass", "rowCount", "byteLength", "sha256"]) ||
    file.path !== "data/" + name ||
    file.dataClass !== number ||
    typeof file.byteLength !== "number" ||
    !Number.isSafeInteger(file.byteLength) ||
    file.byteLength < 0 ||
    !Number.isSafeInteger(file.rowCount)
  )
    return false;
  const hash = createHash("sha256");
  let length = 0,
    rows = 0,
    endsWithLF = true;
  const read = await readFileParts(join(directory, name), file.byteLength, (bytes) => {
    hash.update(bytes);
    length += bytes.length;
    for (let at = bytes.indexOf(10); at >= 0; at = bytes.indexOf(10, at + 1)) rows++;
    endsWithLF = bytes.at(-1) === 10;
  });
  return (
    read &&
    endsWithLF &&
    rows === file.rowCount &&
    length === file.byteLength &&
    hash.digest("hex") === file.sha256
  );
}

async function check(directory: string, expected: string): Promise<boolean> {
  const data = join(directory, "data");
  if (
    !(await containsOnly(directory, ["manifest.json", "manifest.json.sha256", "data"])) ||
    !(await containsOnly(data, EXPECTED))
  )
    return false;
  const sidecar = await small(join(directory, "manifest.json.sha256"), 65);
  if (!sidecar.equals(Buffer.from(expected + "\n"))) return false;
  const manifest = await small(join(directory, "manifest.json"), 65536);
  if (createHash("sha256").update(manifest).digest("hex") !== expected) return false;
  const files = filesOf(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifest)));
  if (!files) return false;
  for (const [i, name] of EXPECTED.entries()) {
    if (!(await matches(data, i + 1, name, files[i]))) return false;
  }
  return true;
}

const [directory, expected] = process.argv.slice(2);
if (process.argv.length !== 4 || !directory || !expected || !DIGEST.test(expected)) {
  process.stderr.write("USAGE: node index.ts DIRECTORY MANIFEST_SHA256\n");
  process.exitCode = 2;
} else if (await check(resolve(directory), expected).catch(() => false)) {
  process.stdout.write("OK\n");
} else {
  process.stderr.write("INVALID\n");
  process.exitCode = 1;
}
