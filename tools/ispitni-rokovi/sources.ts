import { readFileSync } from "node:fs";

import type { SourceConfig } from "./types.ts";

const KEY = /^[a-z0-9-]+$/;

/** Reads and checks `izvori.json`; throws on a malformed file (programmer error, not input). */
export function parseSources(raw: unknown): SourceConfig[] {
  const list = (raw as { sources?: unknown } | null)?.sources;
  if (!Array.isArray(list)) throw new Error("izvori.json: sources must be an array");
  const seen = new Set<string>();
  return list.map((item: unknown, index) => {
    const s = item as Record<string, unknown>;
    const text = (name: string): string => {
      const value = s[name];
      if (typeof value !== "string")
        throw new Error(`izvori.json[${index}].${name} must be a string`);
      return value;
    };
    const key = text("key");
    if (!KEY.test(key) || seen.has(key))
      throw new Error(`izvori.json[${index}].key invalid or repeated`);
    seen.add(key);
    for (const field of ["examPageUrl", "academicCalendarUrl"]) {
      const url = text(field);
      if (url !== "" && !url.startsWith("https://"))
        throw new Error(`izvori.json[${index}].${field} must be https`);
    }
    const limitations = s["limitations"];
    if (!Array.isArray(limitations) || limitations.some((l) => typeof l !== "string")) {
      throw new Error(`izvori.json[${index}].limitations must be strings`);
    }
    return {
      key,
      name: text("name"),
      examPageUrl: text("examPageUrl"),
      academicCalendarUrl: text("academicCalendarUrl"),
      extractor: text("extractor"),
      limitations: limitations as string[],
    };
  });
}

export function loadSources(path: URL): SourceConfig[] {
  return parseSources(JSON.parse(readFileSync(path, "utf8")));
}
