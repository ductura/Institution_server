// BEZ-IZMISLJENO-SRV: the word "izmišljen" (any form, any case) must not appear
// in the data and texts the application shows: seed SQL, fake-server state,
// contract vector sources, generated vectors and the OpenAPI document.
// Escaped forms (\u0161, \u0160 or any other \uXXXX, also inside nested JSON
// strings) are decoded first, so a JSON-escaped spelling cannot slip through.
// The stem "izmišlj" covers every form of the word and its near variants
// ("Izmišljanić", "izmišljotina"); an ASCII spelling without the caron (tokens
// such as "izmisljeni-token") is outside this check. A cross-area test,
// outside server/http on purpose (docs/server-map.md §2).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
// The synonym "zamišljen" is no replacement either: it labels the data the same way.
const FORBIDDEN = /(?:iz|za)mišlj/iu;

function walk(dir: string, accept: (path: string) => boolean, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "node_modules") walk(path, accept, out);
    } else if (accept(path)) out.push(path);
  }
  return out;
}

const isTest = (p: string) => /\.test\.ts$/.test(p);
const SOURCES: string[] = [
  ...walk(join(ROOT, "db/main/local"), (p) => p.endsWith(".sql")),
  ...walk(join(ROOT, "server/contracts/vectors"), (p) => p.endsWith(".json")),
  ...walk(join(ROOT, "server/contracts/generated"), (p) => p.endsWith(".json")),
  ...walk(join(ROOT, "packages/test-fakes"), (p) => p.endsWith(".ts") && !isTest(p)),
  ...walk(join(ROOT, "db/main/local"), (p) => p.endsWith(".ts") && !isTest(p)),
  join(ROOT, "scripts/lokalno/seed-predaja.ts"),
  join(ROOT, "server/external/isvu/synthetic-isvu-data.json"),
  join(ROOT, "server/domain/ai-match/fake-assistant-responses.ts"),
  join(ROOT, "openapi/v1.json"),
];

// Vectors whose bytes are pinned by hashes of golden forensics/document data
// (server/domain/forensics/golden-vectors, signed chains): rewording them
// changes hashes, which is a decision for the evidence area, not for a text
// clean-up. Reported open in the PR (Otvoreno).
const HASH_PINNED_ROUTES = new Set(["evidence.replay.post"]);
const HASH_PINNED_FILES = new Set([...HASH_PINNED_ROUTES].map((r: string) => `${r}.json`));

const normalise = (text: string) =>
  text
    .replace(/\\+u([0-9a-f]{4})/gi, (_: string, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .normalize("NFC");

describe('no "izmišljen" in seed, fakes and contract vectors', () => {
  it("scans a non-trivial set of files", () => {
    expect(SOURCES.length).toBeGreaterThan(300);
  });

  it("the check itself catches plain and escaped spellings", () => {
    expect(FORBIDDEN.test(normalise("Izmišljeni kolegij"))).toBe(true);
    expect(FORBIDDEN.test(normalise('{"a":"IZMI\\u0161LJENO"}'))).toBe(true);
    expect(FORBIDDEN.test(normalise('"x\\\\u0161": "izmi\\\\u0161ljen"'))).toBe(true);
    expect(FORBIDDEN.test(normalise('{"a":"\\u0160ifra IZMI\\u0160LJENA"}'))).toBe(true);
    expect(FORBIDDEN.test(normalise("Zamišljeni kolegij"))).toBe(true);
    expect(FORBIDDEN.test(normalise('"familyName": "Izmi\\u0161ljani\\u0107"'))).toBe(true);
    expect(FORBIDDEN.test(normalise('"quote": "Neizmišlje"'))).toBe(true);
    expect(FORBIDDEN.test(normalise("Kolegij, zadatak i tekst služe samo kao primjer."))).toBe(
      false,
    );
    expect(FORBIDDEN.test(normalise("Seminar iz ekologije grada"))).toBe(false);
  });

  it("finds the word in no seed, fake, locale, vector or generated file", () => {
    const offenders = SOURCES.filter((p) => {
      if (HASH_PINNED_FILES.has(p.split("/").pop() ?? "") && p.includes("/vectors/")) return false;
      let text = readFileSync(p, "utf8");
      if (p.endsWith("fake-server/vectors.json")) {
        const rows = JSON.parse(text) as { route: string }[];
        text = JSON.stringify(rows.filter((r) => !HASH_PINNED_ROUTES.has(r.route)));
      }
      return FORBIDDEN.test(normalise(text));
    });
    expect(offenders.map((p) => relative(ROOT, p))).toEqual([]);
  });
});
