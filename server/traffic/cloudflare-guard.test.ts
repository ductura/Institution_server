// POGON-CLOUDFLARE-PROXY-SRV: Cloudflare ranges and operator networks start
// together only with a signed edge address. Invented values only.
import { describe, expect, it } from "vitest";

import {
  CLOUDFLARE_OPERATOR_PROBLEM,
  type CloudflareGuardInput,
  cloudflareOperatorProblems,
} from "./cloudflare-guard.ts";

const NONE: CloudflareGuardInput = {
  trustedProxies: undefined,
  operatorNetworks: undefined,
  edgeIpKey: undefined,
};
const check = (input: Partial<CloudflareGuardInput>) =>
  cloudflareOperatorProblems({ ...NONE, ...input });

const KEY = "k".repeat(32);
const NETWORKS = "192.0.2.0/24";

describe("cloudflareOperatorProblems", () => {
  it.each([
    ["cloudflare with Render", { trustedProxies: "10.0.0.0/8, cloudflare" }],
    ["cloudflare alone", { trustedProxies: "cloudflare" }],
    ["cloudflare with spaces", { trustedProxies: "10.0.0.0/8 ,  cloudflare  " }],
    ["cloudflare first", { trustedProxies: "cloudflare,10.0.0.0/8" }],
  ])("refuses %s and operator networks without an edge key", (_, env) => {
    expect(check({ ...env, operatorNetworks: NETWORKS })).toEqual([CLOUDFLARE_OPERATOR_PROBLEM]);
  });

  it.each([
    ["an empty key", ""],
    ["a blank key", "   "],
    ["a key shorter than 32 bytes", "k".repeat(31)],
    ["two equal keys", `${KEY},${KEY}`],
  ])("refuses with %s as the edge key", (_, key) => {
    expect(
      check({
        trustedProxies: "10.0.0.0/8, cloudflare",
        operatorNetworks: NETWORKS,
        edgeIpKey: key,
      }),
    ).toEqual([CLOUDFLARE_OPERATOR_PROBLEM]);
  });

  it("refuses a malformed operator network list too (not blank is not empty)", () => {
    expect(check({ trustedProxies: "cloudflare", operatorNetworks: "x" })).toEqual([
      CLOUDFLARE_OPERATOR_PROBLEM,
    ]);
  });

  it.each([
    ["one key", KEY],
    ["two keys", `${KEY},${"m".repeat(40)}`],
  ])("allows the combination with %s as DUCTURA_EDGE_IP_KEY", (_, key) => {
    expect(
      check({
        trustedProxies: "10.0.0.0/8, cloudflare",
        operatorNetworks: NETWORKS,
        edgeIpKey: key,
      }),
    ).toEqual([]);
  });

  it.each([
    ["cloudflare without operator networks", { trustedProxies: "10.0.0.0/8, cloudflare" }],
    [
      "cloudflare with blank operator networks",
      { trustedProxies: "cloudflare", operatorNetworks: "  " },
    ],
    [
      "operator networks without cloudflare",
      { trustedProxies: "10.0.0.0/8", operatorNetworks: NETWORKS },
    ],
    ["operator networks without trusted proxies", { operatorNetworks: NETWORKS }],
    [
      "a suffix that is not the entry",
      { trustedProxies: "10.0.0.0/8, cloudflare2", operatorNetworks: NETWORKS },
    ],
    ["nothing set", {}],
  ])("allows %s", (_, env) => {
    expect(check(env)).toEqual([]);
  });

  it("names the variables, never a value", () => {
    const [line] = check({
      trustedProxies: "cloudflare",
      operatorNetworks: NETWORKS,
      edgeIpKey: "short",
    });
    expect(line).toMatch(/TRUSTED_PROXIES/u);
    expect(line).toMatch(/OPERATOR_ALLOWED_NETWORKS/u);
    expect(line).toMatch(/DUCTURA_EDGE_IP_KEY/u);
    expect(line).not.toContain(NETWORKS);
    expect(line).not.toContain("short");
  });
});
