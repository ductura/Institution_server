// The list of files a package carries in its manifest.json: each file by name, size and
// SHA-256 (D-173). Shared by the process portfolio and the grade record (OC-83), so both are
// written and checked alike. Pure: no network, no database.
import { createHash } from "node:crypto";

import { canonicalizeJcs } from "../forensics/index.ts";

export type ManifestFile = { name: string; size: number; sha256: string };
export type FileListProblem = "file_missing" | "file_mismatch" | "file_unlisted";

const SHA256 = /^[0-9a-f]{64}$/u;
export const sha256Hex = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** `{name}` placeholders replaced by `values`; an unknown name stays as it is. */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{([a-z0-9]+)\}/giu, (whole, name: string) =>
    Object.hasOwn(values, name) ? values[name]! : whole,
  );
}

export const listFiles = (
  files: readonly { readonly name: string; readonly data: Uint8Array }[],
): ManifestFile[] =>
  files.map(({ name, data }) => ({ name, size: data.byteLength, sha256: sha256Hex(data) }));

/** A manifest of `format` that is its own JCS byte for byte and lists its files, or null. */
export function parseFileManifest(
  bytes: Uint8Array,
  format: string,
): (Record<string, unknown> & { files: ManifestFile[] }) | null {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(bytes).toString("utf8"));
    // Its own JCS byte for byte, as it was written: a reordered or reformatted
    // manifest, or bytes that are not UTF-8, are not this one.
    if (!Buffer.from(canonicalizeJcs(value), "utf8").equals(Buffer.from(bytes))) return null;
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const manifest = value as Record<string, unknown>;
  const fileOk = (file: unknown) => {
    if (typeof file !== "object" || file === null) return false;
    const { name, size, sha256 } = file as Record<string, unknown>;
    return (
      typeof name === "string" &&
      Number.isSafeInteger(size) &&
      (size as number) >= 0 &&
      typeof sha256 === "string" &&
      SHA256.test(sha256)
    );
  };
  if (manifest.format !== format || !Array.isArray(manifest.files)) return null;
  return manifest.files.every(fileOk) ? (manifest as never) : null;
}

/** Every listed file is there with its size and SHA-256 and no other file is; null when so. */
export function checkListedFiles(
  manifestName: string,
  listed: readonly ManifestFile[],
  files: ReadonlyMap<string, Uint8Array>,
): FileListProblem | null {
  const names = new Set([manifestName]);
  for (const { name, size, sha256 } of listed) {
    const data = files.get(name);
    if (data === undefined) return "file_missing";
    if (data.byteLength !== size || sha256Hex(data) !== sha256) return "file_mismatch";
    names.add(name);
  }
  for (const name of files.keys()) if (!names.has(name)) return "file_unlisted";
  return null;
}
