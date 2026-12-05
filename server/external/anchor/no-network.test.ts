import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// EVID-JAVNO-SIDRO: tests and CI never reach a real destination or witness.
// The adapter uses only the `fetch` its caller injects, and the destination
// is the owner's choice, so no address is written anywhere in the folder.

const DIR = new URL("./", import.meta.url);
const own = readdirSync(DIR).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
const text = (file: string): string => readFileSync(new URL(file, DIR), "utf8");

const NETWORK_MODULE = /node:(?:https?|http2|net|tls|dgram|dns|child_process)\b/u;
// `fetch(` that is not the injected `deps.fetch(`, and globalThis.fetch.
const GLOBAL_FETCH = /(?<![.\w])fetch\s*\(|globalThis\.fetch|\bXMLHttpRequest\b|\bWebSocket\b/u;
const URL_LITERAL = /https?:\/\/[^\s"'`]+/iu;

describe("no network in the anchor adapter", () => {
  it("scans every source file of the adapter", () => {
    expect(own).toEqual(expect.arrayContaining(["config.ts", "http.ts", "index.ts"]));
  });

  it("imports no network module and never reaches the global fetch", () => {
    const found = own.flatMap((file) => {
      const source = text(file);
      return [
        ...(NETWORK_MODULE.test(source) ? [`${file}: network module`] : []),
        ...(GLOBAL_FETCH.test(source) ? [`${file}: global network call`] : []),
      ];
    });
    expect(found).toEqual([]);
  });

  it("writes no http(s) address in any source file", () => {
    const addresses = own.filter((file) => URL_LITERAL.test(text(file)));
    expect(addresses).toEqual([]);
  });

  it("calls fetch only through the injected deps", () => {
    expect(text("http.ts")).toContain("deps.fetch(");
  });
});
