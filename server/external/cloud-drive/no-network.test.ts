import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// F4-PM2-R21-SRV: tests and CI never call a real provider. The port opens no
// connection itself: it uses only the `fetch` its caller injects (the entry
// point passes the real one), reads no environment of its own and names the
// provider addresses only in drive.ts.

const DIR = new URL("./", import.meta.url);
const own = readdirSync(DIR).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
const text = (file: string): string => readFileSync(new URL(file, DIR), "utf8");

const NETWORK_MODULE = /node:(?:https?|http2|net|tls|dgram|dns|child_process)\b/u;
// `fetch(` that is not the injected call, globalThis.fetch and the environment.
const GLOBAL = /globalThis\.fetch|\bXMLHttpRequest\b|\bWebSocket\b|process\.env/u;
const URL_LITERAL = /https:\/\/[a-z0-9.-]+/giu;

describe("no network in the cloud-drive port", () => {
  it("scans every source file of the port", () => {
    expect(own.sort()).toEqual(["config.ts", "drive.ts", "index.ts", "institution-sources.ts"]);
  });

  it("imports no network module, reaches no global fetch and reads no environment", () => {
    const found = own.flatMap((file) => {
      const source = text(file);
      return [
        ...(NETWORK_MODULE.test(source) ? [`${file}: network module`] : []),
        ...(GLOBAL.test(source) ? [`${file}: global`] : []),
      ];
    });
    expect(found).toEqual([]);
    // The one fetch call is the injected one, wrapped once.
    expect(text("drive.ts").match(/(?<![.\w])fetch\s*\(/gu)).toHaveLength(1);
  });

  it("names only the providers' own hosts, in drive.ts", () => {
    const hosts = new Set(
      own.flatMap((file) => [...text(file).matchAll(URL_LITERAL)].map((m) => `${file} ${m[0]}`)),
    );
    expect([...hosts].sort()).toEqual([
      "drive.ts https://accounts.google.com",
      "drive.ts https://graph.microsoft.com",
      "drive.ts https://login.microsoftonline.com",
      "drive.ts https://oauth2.googleapis.com",
      "drive.ts https://www.googleapis.com",
    ]);
  });
});
