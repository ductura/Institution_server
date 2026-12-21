import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { SharedVectorManifest } from "./manifest.ts";

// Every shared vector lives in server/domain, so it is read from inside this
// folder's parent: the domain boundary (server/domain/index.test.ts) holds.
const SRV_PREFIX = "server/domain/";
const domainRoot = path.dirname(fileURLToPath(new URL(".", import.meta.url)));
const manifest = JSON.parse(
  readFileSync(new URL("web-copies.json", import.meta.url), "utf8"),
) as SharedVectorManifest;

/** The fingerprint the manifest records: SHA-256 hex over LF-normalised text. */
function fingerprint(text: string): string {
  return createHash("sha256").update(text.replace(/\r\n/g, "\n"), "utf8").digest("hex");
}

describe("ARH-R4 shared golden vectors (SRV owns the contract)", () => {
  it("names the owner and lists every shared vector once", () => {
    expect(manifest.owner).toBe("ductura/Institution_server");
    expect(manifest.vectors.length).toBeGreaterThan(0);
    expect(new Set(manifest.vectors.map((v) => v.srv)).size).toBe(manifest.vectors.length);
    expect(new Set(manifest.vectors.map((v) => v.web)).size).toBe(manifest.vectors.length);
  });

  it.each(manifest.vectors)("$srv matches its recorded SHA-256", ({ srv, sha256 }) => {
    expect(sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(srv.startsWith(SRV_PREFIX) && !srv.includes("..")).toBe(true);
    const text = readFileSync(path.join(domainRoot, srv.slice(SRV_PREFIX.length)), "utf8");
    // A change here changes the contract: update web-copies.json and the WEB copy together.
    expect(fingerprint(text)).toBe(sha256);
  });

  it("fingerprints LF-normalised text", () => {
    expect(fingerprint("a\r\nb")).toBe(fingerprint("a\nb"));
  });
});
