import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createFakeClock } from "@ductura/test-fakes/clock";
import {
  createFakeTsa,
  createTestPki,
  toPem,
  type FakeTsaMode,
  type TestPki,
} from "@ductura/test-fakes/tsa";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  buildTimeStampRequest,
  MAX_RESPONSE_BYTES,
  newNonce,
} from "../../server/external/tsa/index.ts";
import { main, REGRESSIONS, TSA_VECTOR_FORMAT, type ReadText } from "./index.ts";

// The vector is made here by the fake TSA, never taken from a real TSA: the
// note is invented and the PKI exists only in memory for this run.
const START = "2026-11-27T03:00:00.000Z";
const SKEW_MS = 120_000;
const NOTE = new TextEncoder().encode("izmišljena bilješka dana 2026-11-27, demo-ustanova.invalid");
const CLI = fileURLToPath(new URL("./index.ts", import.meta.url));

type RawVector = Record<string, unknown>;

let pki: TestPki;
let dir: string;

beforeAll(async () => {
  pki = await createTestPki(new Date(START));
  dir = mkdtempSync(join(tmpdir(), "tsa-vektor-"));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

async function makeVector(
  mode: FakeTsaMode = "valid",
  note: Uint8Array = NOTE,
): Promise<RawVector> {
  const clock = createFakeClock(START);
  const tsa = await createFakeTsa({ mode, pki, clock });
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", note));
  const nonce = newNonce();
  const request = buildTimeStampRequest(digest, nonce);
  if (!request.ok) throw new Error(request.error.code);
  const reply = await tsa.fetch("https://tsa.ductura.invalid/", {
    method: "POST",
    headers: { "content-type": "application/timestamp-query" },
    body: request.value,
  });
  const at = clock.now().getTime();
  return {
    format: TSA_VECTOR_FORMAT,
    note: b64(note),
    nonce: Buffer.from(nonce).toString("hex"),
    request: b64(request.value),
    response: b64(new Uint8Array(await reply.arrayBuffer())),
    anchorsPem: toPem(pki.root.der),
    foreignAnchorsPem: toPem(pki.foreignRoot.der),
    notBefore: new Date(at - SKEW_MS).toISOString(),
    notAfter: new Date(at + SKEW_MS).toISOString(),
  };
}

/** main() over an in-memory file. */
async function run(vector: unknown) {
  const text = typeof vector === "string" ? vector : JSON.stringify(vector);
  const readText: ReadText = async () => text;
  return main(["vektor.json"], readText);
}

const flipByte = (value: unknown, index: number): string => {
  const bytes = Buffer.from(String(value), "base64");
  bytes[index] = (bytes[index] ?? 0) ^ 0x01;
  return bytes.toString("base64");
};

describe("tsa-vektor: a vector made by the fake TSA", () => {
  it("verifies, and each of the six regressions is refused with its code (exit 0)", async () => {
    const { code, output } = await run(await makeVector());
    expect(code).toBe(0);
    expect(output).toContain(`Vektor: ISPRAVNO (genTime ${START})`);
    expect(Object.keys(REGRESSIONS)).toHaveLength(6);
    for (const [name, expected] of Object.entries(REGRESSIONS))
      expect(output).toContain(`Regresija ${name}: odbijeno (${expected}, očekivano ${expected})`);
    expect(output.trimEnd().endsWith("ISPRAVNO: vektor i sve regresije.")).toBe(true);
  });

  it("an empty note still has the changed-note regression refused (exit 0)", async () => {
    const vector = await makeVector("valid", new Uint8Array());
    expect(vector["note"]).toBe("");
    const { code, output } = await run(vector);
    expect(code).toBe(0);
    expect(output).toContain(
      "Regresija changed-note: odbijeno (TSA_IMPRINT_MISMATCH, očekivano TSA_IMPRINT_MISMATCH)",
    );
  });

  it("names the codes the plan asks for", () => {
    expect(REGRESSIONS).toEqual({
      "changed-note": "TSA_IMPRINT_MISMATCH",
      "wrong-nonce": "TSA_NONCE_MISMATCH",
      "gen-time-outside-window": "TSA_GEN_TIME",
      "trailing-bytes": "TSA_MALFORMED",
      "truncated-der": "TSA_MALFORMED",
      "foreign-anchor": "TSA_CHAIN",
    });
  });
});

describe("tsa-vektor: exit 1", () => {
  it("a request that is not the one built from the note and nonce", async () => {
    const vector = await makeVector();
    const { code, output } = await run({ ...vector, note: b64(new TextEncoder().encode("drugo")) });
    expect(code).toBe(1);
    expect(output).toBe("NEISPRAVNO: request request_mismatch\n");
  });

  it("a response changed in one byte of its signature", async () => {
    const vector = await makeVector();
    const length = Buffer.from(String(vector["response"]), "base64").length;
    const { code, output } = await run({
      ...vector,
      response: flipByte(vector["response"], length - 3),
    });
    expect(code).toBe(1);
    expect(output).toMatch(/^NEISPRAVNO: response TSA_[A-Z_]+\n$/u);
  });

  it.each([
    ["stale-gen-time", "TSA_GEN_TIME"],
    ["wrong-nonce", "TSA_NONCE_MISMATCH"],
    ["untrusted-root", "TSA_CHAIN"],
  ] as const)("a response of the fake in mode %s → %s", async (mode, expected) => {
    const { code, output } = await run(await makeVector(mode));
    expect(code).toBe(1);
    expect(output).toBe(`NEISPRAVNO: response ${expected}\n`);
  });

  it("a response over MAX_RESPONSE_BYTES is refused as the client refuses it", async () => {
    const vector = await makeVector();
    const big = new Uint8Array(MAX_RESPONSE_BYTES + 1);
    const { code, output } = await run({ ...vector, response: b64(big) });
    expect(code).toBe(1);
    expect(output).toBe("NEISPRAVNO: response TSA_MALFORMED\n");
  });

  it("a 'foreign' anchor that is the real one: the regression is reported, not hidden", async () => {
    const vector = await makeVector();
    const { code, output } = await run({ ...vector, foreignAnchorsPem: vector["anchorsPem"] });
    expect(code).toBe(1);
    expect(output).toContain(
      "Regresija foreign-anchor: NIJE ODBIJENO KAKO TREBA (OK, očekivano TSA_CHAIN)",
    );
    expect(output.trimEnd().endsWith("NEISPRAVNO: regresija.")).toBe(true);
  });

  it("anchors that are not PEM certificates", async () => {
    const vector = await makeVector();
    expect(await run({ ...vector, anchorsPem: "nije pem" })).toEqual({
      code: 1,
      output: "NEISPRAVNO: anchors anchorsPem\n",
    });
    expect(await run({ ...vector, foreignAnchorsPem: "" })).toEqual({
      code: 1,
      output: "NEISPRAVNO: anchors foreignAnchorsPem\n",
    });
  });
});

describe("tsa-vektor: exit 2", () => {
  it.each([[[]], [["a.json", "b.json"]], [["--help"]]])("arguments %j", async (args) => {
    const { code, output } = await main(args, async () => "{}");
    expect(code).toBe(2);
    expect(output).toMatch(/^Upotreba:/u);
  });

  it("a file that cannot be read or is too large", async () => {
    expect(await main(["x"], async () => null)).toEqual({
      code: 2,
      output: "NEISPRAVNO: file_unreadable\n",
    });
    expect(await main(["x"], async () => "too_large")).toEqual({
      code: 2,
      output: "NEISPRAVNO: file_too_large\n",
    });
  });

  it("text that is not JSON", async () => {
    expect(await run("{nije json")).toEqual({ code: 2, output: "NEISPRAVNO: not_json\n" });
  });

  const broken: [string, (v: RawVector) => unknown][] = [
    ["an array", () => []],
    ["null", () => null],
    ["another format", (v) => ({ ...v, format: "istr-2-offline-vector-v2" })],
    ["an unknown key", (v) => ({ ...v, extra: 1 })],
    ["a missing key", ({ foreignAnchorsPem: _, ...v }) => v],
    ["base64 with whitespace", (v) => ({ ...v, response: ` ${String(v["response"])}` })],
    ["base64url instead of base64", (v) => ({ ...v, note: "-_-_" })],
    ["a nonce of 15 bytes", (v) => ({ ...v, nonce: "01".repeat(15) })],
    ["a nonce in upper case hex", (v) => ({ ...v, nonce: String(v["nonce"]).toUpperCase() })],
    ["a nonce with the high bit set", (v) => ({ ...v, nonce: `ff${"01".repeat(15)}` })],
    ["a nonce with a leading zero byte", (v) => ({ ...v, nonce: `00${"01".repeat(15)}` })],
    ["a date with an offset", (v) => ({ ...v, notBefore: "2026-11-27T04:00:00+01:00" })],
    ["an impossible date", (v) => ({ ...v, notAfter: "2026-02-30T03:00:00Z" })],
    ["a window that ends before it starts", (v) => ({ ...v, notAfter: "2026-11-26T00:00:00Z" })],
    ["anchors that are not a string", (v) => ({ ...v, anchorsPem: ["x"] })],
  ];
  it.each(broken)("not a v1 vector: %s", async (_, change) => {
    expect(await run(change(await makeVector()))).toEqual({
      code: 2,
      output: "NEISPRAVNO: not_a_v1_vector\n",
    });
  });
});

describe("tsa-vektor as a real process", () => {
  const cli = (...argv: string[]) =>
    spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8", timeout: 60_000 });

  it("exit 0 on stdout for a good vector, 1 and 2 on stderr", async () => {
    const good = join(dir, "dobar.json");
    const bad = join(dir, "los.json");
    const vector = await makeVector();
    writeFileSync(good, JSON.stringify(vector));
    writeFileSync(bad, JSON.stringify({ ...vector, anchorsPem: vector["foreignAnchorsPem"] }));

    const ok = cli(good);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("ISPRAVNO: vektor i sve regresije.");

    const failed = cli(bad);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toBe("NEISPRAVNO: response TSA_CHAIN\n");

    const missing = cli(join(dir, "nema.json"));
    expect(missing.status).toBe(2);
    expect(missing.stderr).toBe("NEISPRAVNO: file_unreadable\n");

    expect(cli().status).toBe(2);
  });
});
