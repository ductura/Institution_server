// Snapshot of Cloudflare's ranges and its refresh (POGON-CLOUDFLARE-PROXY-SRV).
// No network: the answer is injected.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CLOUDFLARE_ENTRY, MAX_TRUSTED_PROXIES, parseTrustedProxies } from "./client-ip.ts";
import {
  CLOUDFLARE_IPV4_RANGES,
  CLOUDFLARE_IPV6_RANGES,
  CLOUDFLARE_RANGES_DATE,
} from "./cloudflare-ranges.ts";
import {
  cloudflareDrift,
  CURRENT_CLOUDFLARE_RANGES,
  MAX_CLOUDFLARE_RANGES,
  parseCloudflareAnswer,
  renderCloudflareRanges,
  runCloudflareRefresh,
  type RefreshDeps,
} from "./cloudflare-refresh.ts";

// Cloudflare's own key names, built from entries so naming-convention does not apply.
const answer = (ipv4: unknown, ipv6: unknown) => ({
  success: true,
  errors: [],
  result: Object.fromEntries([
    ["ipv4_cidrs", ipv4],
    ["ipv6_cidrs", ipv6],
    ["etag", "x"],
  ]),
});
const CURRENT = answer([...CLOUDFLARE_IPV4_RANGES], [...CLOUDFLARE_IPV6_RANGES]);

describe("the snapshot", () => {
  it("is exactly what the generator writes", () => {
    const file = readFileSync(new URL("./cloudflare-ranges.ts", import.meta.url), "utf8");
    expect(file).toBe(renderCloudflareRanges(CLOUDFLARE_RANGES_DATE, CURRENT_CLOUDFLARE_RANGES));
  });

  it("passes the checks a fresh answer must pass", () => {
    expect(parseCloudflareAnswer(CURRENT)).toEqual({ ok: true, ranges: CURRENT_CLOUDFLARE_RANGES });
  });

  it(`leaves room in TRUSTED_PROXIES (${MAX_TRUSTED_PROXIES}) for our own hops`, () => {
    const count = CLOUDFLARE_IPV4_RANGES.length + CLOUDFLARE_IPV6_RANGES.length;
    expect(count).toBeLessThanOrEqual(MAX_CLOUDFLARE_RANGES);
    expect(MAX_CLOUDFLARE_RANGES).toBeLessThan(MAX_TRUSTED_PROXIES);
    expect(parseTrustedProxies(CLOUDFLARE_ENTRY)).toHaveLength(count);
  });
});

describe("parseCloudflareAnswer", () => {
  it.each([
    ["no object", null],
    ["a list", []],
    ["success false", { ...CURRENT, success: false }],
    ["success as text", { ...CURRENT, success: "true" }],
    ["no result", { success: true }],
    ["no IPv4 list", answer(undefined, ["2400:cb00::/32"])],
    ["an empty IPv4 list", answer([], ["2400:cb00::/32"])],
    ["an empty IPv6 list", answer(["173.245.48.0/20"], [])],
    ["a number", answer([173], ["2400:cb00::/32"])],
    ["a name", answer(["cloudflare.com"], ["2400:cb00::/32"])],
    ["host bits", answer(["173.245.48.1/20"], ["2400:cb00::/32"])],
    ["a range broader than /8", answer(["0.0.0.0/1"], ["2400:cb00::/32"])],
    ["an IPv6 range broader than /16", answer(["173.245.48.0/20"], ["2000::/3"])],
    ["IPv6 in the IPv4 list", answer(["2400:cb00::/32"], ["2606:4700::/32"])],
    ["IPv4 in the IPv6 list", answer(["173.245.48.0/20"], ["103.21.244.0/22"])],
    ["mapped IPv4 in the IPv6 list", answer(["173.245.48.0/20"], ["::ffff:103.21.244.0/118"])],
    ["the same range twice", answer(["173.245.48.0/20", "173.245.48.0/20"], ["2400:cb00::/32"])],
    ["a padded entry", answer([" 173.245.48.0/20"], ["2400:cb00::/32"])],
  ])("refuses %s", (_name, body) => {
    expect(parseCloudflareAnswer(body).ok).toBe(false);
  });

  it(`refuses more than ${MAX_CLOUDFLARE_RANGES} ranges instead of cutting the list`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `198.51.${i}.0/24`);
    expect(
      parseCloudflareAnswer(answer(many(MAX_CLOUDFLARE_RANGES - 1), ["2400:cb00::/32"])).ok,
    ).toBe(true);
    expect(parseCloudflareAnswer(answer(many(MAX_CLOUDFLARE_RANGES), ["2400:cb00::/32"]))).toEqual({
      ok: false,
      reason: `more than ${MAX_CLOUDFLARE_RANGES} ranges`,
    });
  });

  it("reads only own properties", () => {
    const inherited = Object.create({ success: true, result: CURRENT.result }) as unknown;
    expect(parseCloudflareAnswer(inherited).ok).toBe(false);
  });
});

describe("cloudflareDrift", () => {
  it("lists ranges added and removed, and nothing for the same set in another order", () => {
    const fetched = { ipv4: ["198.51.100.0/24", "173.245.48.0/20"], ipv6: ["2400:cb00::/32"] };
    const current = { ipv4: ["173.245.48.0/20", "103.21.244.0/22"], ipv6: ["2400:cb00::/32"] };
    expect(cloudflareDrift(current, fetched)).toEqual({
      added: ["198.51.100.0/24"],
      removed: ["103.21.244.0/22"],
    });
    expect(cloudflareDrift(current, { ...current, ipv4: [...current.ipv4].reverse() })).toEqual({
      added: [],
      removed: [],
    });
  });
});

describe("renderCloudflareRanges", () => {
  it("refuses a date that is not YYYY-MM-DD", () => {
    expect(() => renderCloudflareRanges("19. 12. 2026.", CURRENT_CLOUDFLARE_RANGES)).toThrow();
  });
});

describe("runCloudflareRefresh", () => {
  function deps(args: string[], body: unknown | (() => never)) {
    const printed: string[] = [];
    const written: string[] = [];
    const run: RefreshDeps = {
      args,
      fetchAnswer: async () => (typeof body === "function" ? (body as () => never)() : body),
      write: (text) => written.push(text),
      today: () => "2027-01-02",
      print: (line) => printed.push(line),
    };
    return { run, printed, written };
  }
  const CHANGED = answer(
    [...CLOUDFLARE_IPV4_RANGES, "198.51.100.0/24"],
    [...CLOUDFLARE_IPV6_RANGES],
  );

  it("is 0 and writes nothing when the snapshot is current, also with --write", async () => {
    for (const args of [[], ["--write"]]) {
      const { run, written } = deps(args, CURRENT);
      expect(await runCloudflareRefresh(run)).toBe(0);
      expect(written).toEqual([]);
    }
  });

  it("is 1, prints the difference and writes nothing on drift without --write", async () => {
    const { run, printed, written } = deps([], CHANGED);
    expect(await runCloudflareRefresh(run)).toBe(1);
    expect(printed).toContain("+ 198.51.100.0/24");
    expect(written).toEqual([]);
  });

  it("rewrites the snapshot on drift with --write", async () => {
    const { run, written } = deps(["--write"], CHANGED);
    expect(await runCloudflareRefresh(run)).toBe(0);
    const ranges = parseCloudflareAnswer(CHANGED);
    if (!ranges.ok) throw new Error("bad test answer");
    expect(written).toEqual([renderCloudflareRanges("2027-01-02", ranges.ranges)]);
  });

  it("is 2 and writes nothing for an unusable answer, a failed fetch or a bad argument", async () => {
    const cases: [string[], unknown][] = [
      [["--write"], answer(["0.0.0.0/1"], [...CLOUDFLARE_IPV6_RANGES])],
      [
        ["--write"],
        () => {
          throw new Error("offline");
        },
      ],
      [["--wirte"], CHANGED],
    ];
    for (const [args, body] of cases) {
      const { run, written } = deps(args, body);
      expect(await runCloudflareRefresh(run)).toBe(2);
      expect(written).toEqual([]);
    }
  });
});
