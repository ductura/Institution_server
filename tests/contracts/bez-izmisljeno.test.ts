// BEZ-IZMISLJENO-SRV: the word "izmišljen" (any form, any case) must not appear
// in the data and texts the application shows: seed SQL, fake-server state,
// contract vector sources, generated vectors and the OpenAPI document.
// Escaped forms (\u0161, \u0160 or any other \uXXXX, also inside nested JSON
// strings) are decoded first, so a JSON-escaped spelling cannot slip through.
// Every base64 string value of a JSON file is decoded as well: a ZIP (the DOCX,
// PPTX and XLSX bodies of export and import vectors) is unpacked and each entry
// is read as text, any other base64 is read as UTF-8 text when it is valid.
// The stem "izmišlj" covers every form of the word and its near variants
// ("Izmišljanić", "izmišljotina"); an ASCII spelling without the caron (tokens
// such as "izmisljeni-token") is outside this check. A cross-area test,
// outside server/http on purpose (docs/server-map.md §2).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { strToU8, unzipSync, zipSync } from "fflate";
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
  ...walk(join(ROOT, "scripts"), (p) => /\.(?:ts|mjs|sql)$/.test(p) && !isTest(p)),
  join(ROOT, "server/external/isvu/synthetic-isvu-data.json"),
  join(ROOT, "server/domain/ai-match/fake-assistant-responses.ts"),
  join(ROOT, "openapi/v1.json"),
];

// Vectors whose bytes are pinned by hashes of golden forensics/document data
// (server/domain/forensics/golden-vectors/evidence-v2.json, signed chains): the
// base64 segments and documents of evidence.commit(-four).post and the documents
// evidence.open.post answers carry documentHash, headSegmentHash and signed
// receipts over those exact bytes. Rewording them changes hashes and
// signatures, which is a decision for the evidence area (risk critical), not for
// a text clean-up. Reported open in the PR (Otvoreno).
const HASH_PINNED_ROUTES = new Set([
  "evidence.replay.post",
  "evidence.replay-authors.post",
  "evidence.team-changes.post",
  "evidence.commit.post",
  "evidence.commit-four.post",
  "evidence.commit-paste.post",
  "evidence.open.post",
]);
const HASH_PINNED_FILES = new Set([...HASH_PINNED_ROUTES].map((r: string) => `${r}.json`));

const BASE64 = /^(?:[A-Za-z0-9+/]{4}){4,}(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const UTF8 = new TextDecoder("utf-8", { fatal: true });

/**
 * The text a base64 value carries: every entry of a ZIP, or the UTF-8 text; "" when it is neither.
 * A deliberately broken ZIP (refusal vectors of the importers) is read as its raw bytes, where
 * stored (uncompressed) entries stay readable.
 */
function decodedText(value: string): string {
  if (!BASE64.test(value)) return "";
  const bytes = new Uint8Array(Buffer.from(value, "base64"));
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    try {
      return Object.entries(unzipSync(bytes))
        .map(([name, entry]) => `${name}\n${new TextDecoder("utf-8").decode(entry)}`)
        .join("\n");
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
  try {
    return UTF8.decode(bytes);
  } catch {
    return "";
  }
}

/** Every base64 string value of a parsed JSON value, decoded (strings only, keys stay as they are). */
function decodedValues(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    const text = decodedText(value);
    if (text !== "") out.push(text);
  } else if (Array.isArray(value)) {
    for (const inner of value) decodedValues(inner, out);
  } else if (typeof value === "object" && value !== null) {
    for (const inner of Object.values(value)) decodedValues(inner, out);
  }
  return out;
}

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

  it("the check reads the entries of a base64 ZIP and base64 text", () => {
    const zip = (text: string) =>
      Buffer.from(zipSync({ "word/document.xml": strToU8(`<w:t>${text}</w:t>`) })).toString(
        "base64",
      );
    const scan = (value: unknown) => FORBIDDEN.test(normalise(decodedValues(value).join("\n")));
    expect(scan({ response: { body: zip("Izmišljeni rad o kompostiranju") } })).toBe(true);
    expect(scan([{ body: zip("Rad o kućnom kompostiranju") }])).toBe(false);
    expect(
      scan({ document: Buffer.from('{"text":"Izmišljeni Student"}').toString("base64") }),
    ).toBe(true);
    expect(scan({ body: "UEsDBBQ=" })).toBe(false);
  });

  it("finds the word in no seed, fake, script, vector or generated file, nor in their base64 bodies", () => {
    const offenders = SOURCES.filter((p) => {
      if (HASH_PINNED_FILES.has(p.split("/").pop() ?? "") && p.includes("/vectors/")) return false;
      let text = readFileSync(p, "utf8");
      if (p.endsWith("fake-server/vectors.json")) {
        const rows = JSON.parse(text) as { route: string }[];
        text = JSON.stringify(rows.filter((r) => !HASH_PINNED_ROUTES.has(r.route)));
      }
      if (p.endsWith(".json")) text += `\n${decodedValues(JSON.parse(text)).join("\n")}`;
      return FORBIDDEN.test(normalise(text));
    });
    expect(offenders.map((p) => relative(ROOT, p))).toEqual([]);
  });
});
