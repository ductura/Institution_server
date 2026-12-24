import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

// The release the packages were taken from; izdanje.test.ts checks every file against it.
const RELEASE = JSON.parse(
  readFileSync(new URL("../../../server/domain/lekta/izdanje.json", import.meta.url), "utf8"),
) as {
  lektaCommit: string;
  profila: number;
  naslovnica: number;
  izjava: number;
  citatnihStilova: number;
};

const DIR = new URL("../../../server/domain/lekta/paketi/naslovnice/", import.meta.url);

describe("shipped title-page descriptions", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
  const items = files.map((f) => ({
    f,
    v: JSON.parse(readFileSync(new URL(f, DIR), "utf8")) as {
      id: string;
      fakultet: string;
      lektaCommit: string;
      polja: { role: string }[];
      izvori: { datoteka: string; sha256: string }[];
    },
  }));

  it("covers every template of every unit, one file each, at one pinned commit", () => {
    expect(items.length).toBe(RELEASE.naslovnica);
    for (const { f, v } of items) {
      expect(f).toBe(`${v.id}.json`);
      expect(v.lektaCommit).toBe(RELEASE.lektaCommit.slice(0, 12));
    }
  });

  it("every description has fields and sha256-pinned sources", () => {
    for (const { v } of items) {
      expect(v.polja.length, v.id).toBeGreaterThan(0);
      expect(v.izvori[0]?.datoteka).toBe("data/title-pages/templates.json");
      for (const s of v.izvori) expect(s.sha256, s.datoteka).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("holds references only: no quote and no note of a source", () => {
    for (const { v } of items)
      expect(JSON.stringify(v), v.id).not.toMatch(/"(quote|quoteRaw|sourceNote|notes|napomene)":/);
  });
});
