// Read-only TypeScript port of ductura/studio src/js/paket12.js at 57dccee1.
// Keep the original ZIP checks and canonical hash algorithm. Node supplies SHA
// directly. Validate the pilot subset before constructing any result.
import { createHash } from "node:crypto";

import { Type, type Static } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
const MAX_ENTRIES = 4096;
function text(b: Uint8Array) {
  const input = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  const value = input.toString("utf8");
  if (!Buffer.from(value, "utf8").equals(input)) throw new TypeError();
  return value;
}
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array) {
  let c = 0xffffffff;
  for (const byte of b) c = CRC[(c ^ byte) & 255]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const digest = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function canonical(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw Error("canonical: broj");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (typeof v === "object") {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) throw Error("canonical: objekt");
    return (
      "{" +
      Object.keys(v)
        .sort()
        .map((k) => {
          if ((v as Record<string, unknown>)[k] === undefined) throw Error("canonical: undefined");
          return JSON.stringify(k) + ":" + canonical((v as Record<string, unknown>)[k]);
        })
        .join(",") +
      "}"
    );
  }
  throw Error("canonical: vrsta");
}
function safePath(name: string) {
  if (typeof name !== "string" || !name || name.length > 255) return false;
  if (/[\u0000-\u001f\u007f\\:]/.test(name) || name.startsWith("/")) return false;
  const parts = name.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return false;
  return (
    name === "manifest.json" ||
    (parts.length >= 2 && (parts[0] === "blocks" || parts[0] === "history"))
  );
}
function unzip(bytes: Uint8Array, limit: number) {
  if (!(bytes instanceof Uint8Array)) throw new Error("zip");
  if (bytes.length > limit) throw new Error("velicina");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (
      v.getUint32(i, true) === 0x06054b50 &&
      i + 22 + v.getUint16(i + 20, true) === bytes.length
    ) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip");
  const count = v.getUint16(eocd + 10, true),
    cdSize = v.getUint32(eocd + 12, true),
    cdOffset = v.getUint32(eocd + 16, true);
  if (
    v.getUint16(eocd + 4, true) ||
    v.getUint16(eocd + 6, true) ||
    v.getUint16(eocd + 8, true) !== count
  )
    throw new Error("zip");
  if (count > MAX_ENTRIES) throw new Error("zip");
  if (cdOffset + cdSize > eocd) throw new Error("zip");
  const entries = new Map<string, Uint8Array>();
  let p = cdOffset,
    total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > eocd || v.getUint32(p, true) !== 0x02014b50) throw new Error("zip");
    const flags = v.getUint16(p + 8, true),
      method = v.getUint16(p + 10, true),
      crc = v.getUint32(p + 16, true);
    const csize = v.getUint32(p + 20, true),
      usize = v.getUint32(p + 24, true);
    const nl = v.getUint16(p + 28, true),
      xl = v.getUint16(p + 30, true),
      cl = v.getUint16(p + 32, true),
      off = v.getUint32(p + 42, true);
    if (p + 46 + nl + xl + cl > eocd) throw new Error("zip");
    let name;
    try {
      name = text(bytes.subarray(p + 46, p + 46 + nl));
    } catch {
      throw new Error("putanja");
    }
    p += 46 + nl + xl + cl;
    if (flags & 1) throw new Error("zip");
    if (name.endsWith("/")) {
      if (usize || !safePath(name.slice(0, -1) + "/x")) throw new Error("putanja");
      continue;
    }
    if (!safePath(name)) throw new Error("putanja");
    if (method !== 0 || csize !== usize) throw new Error("zip");
    total += usize;
    if (total > limit) throw new Error("velicina");
    if (entries.has(name)) throw new Error("zip");
    if (off + 30 > cdOffset || v.getUint32(off, true) !== 0x04034b50) throw new Error("zip");
    const lnl = v.getUint16(off + 26, true),
      lxl = v.getUint16(off + 28, true),
      start = off + 30 + lnl + lxl;
    if (start + usize > cdOffset) throw new Error("zip");
    let lname;
    try {
      lname = text(bytes.subarray(off + 30, off + 30 + lnl));
    } catch {
      lname = null;
    }
    if (lname !== name) throw new Error("zip");
    const data = bytes.slice(start, start + usize);
    if (crc32(data) !== crc) throw new Error("zip");
    entries.set(name, data);
  }
  return entries;
}

const sha = Type.String({ pattern: "^[a-f0-9]{64}$" });
const timestamp = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d{1,3})?(Z|[+-]\\d{2}:\\d{2})$",
});
const file = Type.String({ minLength: 1, maxLength: 255 });
const blockId = Type.String({ pattern: "^blk_[a-f0-9]{32}$" });
const size = Type.Integer({ minimum: 0, maximum: 48000000 });
const short = Type.String({ minLength: 1, maxLength: 120 });
const variant = Type.Union([Type.String({ pattern: "^var_[A-Za-z0-9_-]{1,80}$" }), Type.Null()]);
const closed = { additionalProperties: false };
const asset = Type.Object(
  {
    file,
    hash: sha,
    size,
    type: Type.Union([
      Type.Literal("image/png"),
      Type.Literal("image/svg+xml"),
      Type.Literal("application/json"),
      Type.Literal("application/x-ipynb+json"),
      Type.Literal("text/plain"),
    ]),
  },
  closed,
);
const kind = Type.Union([
  Type.Literal("text"),
  Type.Literal("sketch"),
  Type.Literal("ink"),
  Type.Literal("model"),
  Type.Literal("image"),
  Type.Literal("code"),
]);
const manifestSchema = Type.Object(
  {
    format: Type.Literal("ductura-studio-paket"),
    v: Type.Literal(1),
    exportedAt: timestamp,
    studio: Type.String({ minLength: 1, maxLength: 40 }),
    packageHash: sha,
    blocks: Type.Array(
      Type.Object(
        {
          id: blockId,
          kind,
          title: Type.String({ minLength: 1, maxLength: 200 }),
          file,
          hash: sha,
          size,
          assets: Type.Array(asset, { maxItems: 16 }),
          fromVariant: variant,
          history: Type.Union([file, Type.Null()]),
          historyHash: Type.Union([sha, Type.Null()]),
        },
        closed,
      ),
      { minItems: 1, maxItems: 500 },
    ),
  },
  closed,
);
const eventId = Type.String({ pattern: "^evt_[A-Za-z0-9_-]{1,80}$" });
const historySchema = Type.Object(
  {
    format: Type.Literal("ductura-studio-povijest"),
    v: Type.Literal(1),
    block: blockId,
    events: Type.Array(
      Type.Object(
        {
          v: Type.Literal(12),
          id: eventId,
          project: Type.String({ pattern: "^prj_[A-Za-z0-9_-]{1,80}$" }),
          variant: Type.Optional(variant),
          source: Type.Object({ kind: Type.Literal("studio"), app: Type.Optional(short) }, closed),
          type: Type.String({
            pattern: "^(edit|save|snapshot|import|comment|revision|share|export)$",
          }),
          at: timestamp,
          timing: Type.Union([
            Type.Literal("sample"),
            Type.Literal("estimated"),
            Type.Literal("recorded"),
            Type.Literal("file-mtime"),
          ]),
          granularity: Type.String({ pattern: "^(action|save)$" }),
          hash: sha,
          parent: Type.Optional(Type.Union([eventId, Type.Null()])),
          group: Type.Optional(Type.Union([short, Type.Null()])),
          payload: Type.Optional(Type.Null()),
          privacy: Type.String({ pattern: "^(private|phase|final)$" }),
        },
        closed,
      ),
      { maxItems: 50000 },
    ),
  },
  closed,
);
const bodySchema = Type.Object(
  { format: Type.Literal("ductura-studio-blok"), v: Type.Literal(1), kind, data: Type.Unknown() },
  closed,
);
const json = (bytes: Uint8Array): unknown => JSON.parse(text(bytes)) as unknown;
function requireShape(ok: unknown): asserts ok {
  if (!ok) throw new TypeError("invalid_document");
}
export function readPackage(bytes: Uint8Array, limit: number) {
  const files = unzip(bytes, limit);
  const take = (name: string, hash?: string, length?: number) => {
    const data = files.get(name);
    requireShape(
      data &&
        (length === undefined || data.byteLength === length) &&
        (!hash || digest(data) === hash),
    );
    files.delete(name);
    return data;
  };
  const manifest = json(take("manifest.json"));
  requireShape(Value.Check(manifestSchema, manifest));
  const { packageHash, ...rest } = manifest;
  requireShape(digest(canonical(rest)) === packageHash);
  const blocks = manifest.blocks.map((b) => {
    requireShape(b.file === "blocks/" + b.id + ".json");
    const body = json(take(b.file, b.hash, b.size));
    requireShape(Value.Check(bodySchema, body) && body.kind === b.kind);
    const assets = b.assets.map((a) => {
      const root = "blocks/" + b.id + "/",
        name = a.file.slice(root.length);
      requireShape(a.file.startsWith(root) && /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(name));
      return { name, type: a.type, hash: a.hash, bytes: take(a.file, a.hash, a.size) };
    });
    const list = assets
      .map(({ name, type, hash }) => ({ name, type, hash }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    requireShape(
      b.id ===
        "blk_" + digest(canonical({ assets: list, data: body.data, kind: b.kind })).slice(0, 32),
    );
    let history: Static<typeof historySchema>["events"] | null = null;
    if (b.history !== null) {
      requireShape(b.history === "history/" + b.id + ".json" && b.historyHash !== null);
      const record = json(take(b.history, b.historyHash));
      requireShape(Value.Check(historySchema, record) && record.block === b.id);
      history = record.events;
    } else requireShape(b.historyHash === null);
    return { id: b.id, kind: b.kind, data: body.data, assets, history };
  });
  requireShape(files.size === 0);
  return { manifest, blocks };
}
