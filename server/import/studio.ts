// The reference reader checks the ZIP, manifest, every block, attachment,
// history and stable id. A failed result can contain partially decoded blocks.
import { createHash } from "node:crypto";

import { MAX_IMPORT_RAW_BYTES } from "../contracts/index.ts";

import { readPackage } from "./studio-reader.ts";

type Block = Awaited<ReturnType<typeof readPackage>>["blocks"][number];
const SHA = /^[a-f0-9]{64}$/u;

function instant(value: string): string {
  const iso = new Date(value).toISOString();
  if (iso.length !== 24) throw new RangeError();
  return iso;
}

function sectionGroup(data: unknown, projection: string[][]): string | null {
  if (
    !data ||
    typeof data !== "object" ||
    !("format" in data) ||
    data.format !== "ductura-tekst-1" ||
    !("paragraphs" in data) ||
    !Array.isArray(data.paragraphs) ||
    !data.paragraphs.length
  )
    return null;
  const paragraphs = data.paragraphs.map((row: unknown) => {
    if (
      !row ||
      typeof row !== "object" ||
      !("style" in row) ||
      !("text" in row) ||
      typeof row.style !== "string" ||
      typeof row.text !== "string"
    )
      throw new TypeError();
    projection.push([/^h[123]$/.test(row.style) ? row.style : "p", row.text]);
    return { style: row.style, text: row.text };
  });
  return (
    "tekst-" + createHash("sha256").update(JSON.stringify(paragraphs)).digest("hex").slice(0, 20)
  );
}

type StoredPng = (bytes: Buffer) => Buffer | undefined;

function project(block: Block, hash: string, storedPng: StoredPng, title: string) {
  const projection: string[][] = [];
  const group = block.kind === "text" ? sectionGroup(block.data, projection) : null;
  if (
    !block.data ||
    typeof block.data !== "object" ||
    Array.isArray(block.data) ||
    (block.kind === "text" && (!group || block.assets.length))
  )
    throw new TypeError();
  if (block.kind === "code") {
    if (
      block.assets.some((a) => a.type !== "application/x-ipynb+json") ||
      !block.data ||
      typeof block.data !== "object" ||
      !("files" in block.data) ||
      !Array.isArray(block.data.files) ||
      !block.data.files.length ||
      !block.data.files.every(
        (f: unknown) =>
          f &&
          typeof f === "object" &&
          "name" in f &&
          "body" in f &&
          typeof f.name === "string" &&
          typeof f.body === "string",
      )
    )
      throw new TypeError();
    for (const file of block.data.files as { name: string; body: string }[])
      projection.push(["code", file.name, file.body]);
  } else if (block.kind !== "text") {
    const pngs = block.assets.filter((a) => a.type === "image/png");
    const png = pngs[0]?.bytes;
    if (
      pngs.length !== 1 ||
      !png ||
      png.length < 33 ||
      Buffer.from(png.subarray(0, 8)).toString("hex") !== "89504e470d0a1a0a"
    )
      throw new TypeError();
    const stored = storedPng(Buffer.from(png));
    if (!stored) throw new TypeError();
    projection.push(["image", title, createHash("sha256").update(stored).digest("hex")]);
    const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const pixels = header.getUint32(16) * header.getUint32(20);
    if (!pixels || pixels > 32000000) throw new TypeError();
  }
  if ((block.history?.length ?? 0) > 50000 || !SHA.test(hash)) throw new TypeError();
  const history =
    block.history?.map((e) => {
      if (
        e.source.kind !== "studio" ||
        e.payload != null ||
        typeof e.hash !== "string" ||
        !SHA.test(e.hash)
      )
        throw new TypeError();
      // Reject the legacy unscoped "tekst" history, even on a valid ZIP.
      if (group && e.group !== "platno" && e.group !== group) throw new TypeError();
      return { at: instant(e.at), hash: e.hash, timing: e.timing };
    }) ?? null;
  const projectionHash = createHash("sha256").update(JSON.stringify(projection)).digest("hex");
  return { blockId: block.id, kind: block.kind, hash, history, projectionHash };
}

export function inspectStudio(bytes: Uint8Array, expectedHash: string, storedPng: StoredPng) {
  if (!bytes.length || bytes.length > MAX_IMPORT_RAW_BYTES || bytes[0] !== 80 || bytes[1] !== 75)
    return null;
  try {
    const result = readPackage(bytes, MAX_IMPORT_RAW_BYTES);
    const manifest = result.manifest;
    if (
      !manifest ||
      manifest.packageHash !== expectedHash ||
      manifest.blocks.length !== result.blocks.length
    )
      return null;
    const blocks = result.blocks.map((block, i) => {
      const row = manifest.blocks[i];
      if (!row || row.id !== block.id) throw new TypeError();
      return project(block, row.hash, storedPng, row.title);
    });
    return { packageHash: expectedHash, exportedAt: instant(manifest.exportedAt), blocks };
  } catch {
    // No errors from the decoder, file names, or project content cross this boundary.
    return null;
  }
}
