// Signed client address from the web server's hop (SRV-IP-LANAC, Ductus#2063
// c.7281319823, wire details c.7281379758). Only documentation addresses
// (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32) and keys
// made of repeated bytes.
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";

import { describe, expect, it } from "vitest";

import {
  clientIpLayer,
  clientIpOf,
  parseTrustedProxies,
  signedClientIp,
  type EdgeIpRequest,
  type TrustedProxies,
} from "./client-ip.ts";
import {
  EDGE_IP_HEADERS,
  edgeIpMessage,
  edgeIpSignatureValid,
  type EdgeIpKeys,
  NO_EDGE_IP_KEYS,
  parseEdgeIpKeys,
  signEdgeIp,
} from "./edge-ip.ts";

const KEY_01 = Buffer.alloc(32, 0x01);
const KEY_02 = Buffer.alloc(32, 0x02);
// DUCTURA_EDGE_IP_KEY holds the key text itself; these are its 32 bytes.
const TEXT_01 = KEY_01.toString("utf8");
const TEXT_02 = KEY_02.toString("utf8");

// The shared vector of SRV-IP-LANAC and WEB-IP-LANAC: both PRs check this value.
const VECTOR_MESSAGE = "v1|192.0.2.10|1700000000|GET|/api/v1/session";
const VECTOR_SIGNATURE = "d11aSaAI0Qtup0kyjD7AoMmNDA1aNTVK8xJQXmc-S-0";

const NOW_S = 1_700_000_000;
const NOW_MS = NOW_S * 1000;
const CLIENT = "203.0.113.7";
const PEER = "192.0.2.10";

function keys(text: string): EdgeIpKeys {
  const parsed = parseEdgeIpKeys(text);
  if (parsed === null) throw new Error("bad test keys");
  return parsed;
}

type Signed = {
  address?: string;
  ts?: string;
  method?: string;
  path?: string;
  key?: Buffer;
};

/** Headers as the web server would send them, with one part changed. */
function signed(over: Signed = {}): Record<string, string> {
  const address = over.address ?? CLIENT;
  const ts = over.ts ?? String(NOW_S);
  const message = edgeIpMessage(address, ts, over.method ?? "GET", over.path ?? "/api/v1/session");
  return {
    [EDGE_IP_HEADERS.address]: address,
    [EDGE_IP_HEADERS.timestamp]: ts,
    [EDGE_IP_HEADERS.signature]: signEdgeIp(over.key ?? KEY_01, message),
  };
}

function edgeRequest(
  headers: Record<string, string | readonly string[] | undefined>,
  method = "GET",
  url = "/api/v1/session",
): EdgeIpRequest {
  return { method, url, header: (name) => headers[name] };
}

describe("shared vector", () => {
  it("signs v1|192.0.2.10|1700000000|GET|/api/v1/session under 32 bytes of 0x01", () => {
    expect(edgeIpMessage("192.0.2.10", "1700000000", "GET", "/api/v1/session")).toBe(
      VECTOR_MESSAGE,
    );
    expect(signEdgeIp(KEY_01, VECTOR_MESSAGE)).toBe(VECTOR_SIGNATURE);
    expect(edgeIpSignatureValid(keys(TEXT_01), VECTOR_MESSAGE, VECTOR_SIGNATURE)).toBe(true);
  });
});

describe("parseEdgeIpKeys", () => {
  it("unset or blank is no key", () => {
    expect(parseEdgeIpKeys(undefined)).toBe(NO_EDGE_IP_KEYS);
    expect(parseEdgeIpKeys("")).toEqual([]);
    expect(parseEdgeIpKeys(" \t ")).toEqual([]);
  });

  it("takes one key or two for rotation, as the UTF-8 bytes of the trimmed text", () => {
    expect(keys(TEXT_01)).toEqual([KEY_01]);
    expect(keys(` ${TEXT_01} , ${TEXT_02} `)).toEqual([KEY_01, KEY_02]);
    const hexLooking = "ab".repeat(32);
    expect(keys(hexLooking)).toEqual([Buffer.from(hexLooking, "utf8")]);
    // 16 two-byte characters are 32 bytes.
    expect(keys("č".repeat(16))).toEqual([Buffer.from("č".repeat(16), "utf8")]);
    expect(Object.isFrozen(keys(TEXT_01))).toBe(true);
  });

  it.each([
    ["31 bytes", "k".repeat(31)],
    ["31 bytes once trimmed", ` ${"k".repeat(31)} `],
    ["an empty entry", `${TEXT_01},`],
    ["three keys", `${TEXT_01},${TEXT_02},${"m".repeat(32)}`],
    ["the same key twice", `${TEXT_01}, ${TEXT_01}`],
  ])("refuses %s", (_name, text) => {
    expect(parseEdgeIpKeys(text)).toBeNull();
  });

  it("never decodes the text as hex", () => {
    const hex = "01".repeat(32);
    const vector = signEdgeIp(KEY_01, VECTOR_MESSAGE);
    expect(edgeIpSignatureValid(keys(hex), VECTOR_MESSAGE, vector)).toBe(false);
  });
});

describe("signedClientIp", () => {
  const one = keys(TEXT_01);

  it("takes the signed address", () => {
    expect(signedClientIp(edgeRequest(signed()), one, NOW_MS)).toBe(CLIENT);
    const six = "2001:db8::7";
    expect(signedClientIp(edgeRequest(signed({ address: six })), one, NOW_MS)).toBe(six);
  });

  it("signs the path without the query", () => {
    const request = edgeRequest(signed(), "GET", "/api/v1/session?x=1");
    expect(signedClientIp(request, one, NOW_MS)).toBe(CLIENT);
  });

  it("takes the timestamp up to 60 seconds either way", () => {
    for (const ms of [NOW_MS - 60_000, NOW_MS + 60_000]) {
      expect(signedClientIp(edgeRequest(signed()), one, ms)).toBe(CLIENT);
    }
  });

  it("reads nothing without a key", () => {
    const read: string[] = [];
    const request: EdgeIpRequest = {
      method: "GET",
      url: "/api/v1/session",
      header: (name) => {
        read.push(name);
        return signed()[name];
      },
    };
    expect(signedClientIp(request, NO_EDGE_IP_KEYS, NOW_MS)).toBeNull();
    expect(read).toEqual([]);
  });

  it.each<[string, Record<string, string | readonly string[] | undefined>, string?, string?]>([
    ["another key", signed({ key: KEY_02 })],
    ["a stale timestamp", signed({ ts: String(NOW_S - 61) })],
    ["a timestamp from the future", signed({ ts: String(NOW_S + 61) })],
    ["another method", signed({ method: "POST" })],
    ["another path", signed({ path: "/api/v1/other" })],
    ["the address in upper case", signed({ address: "2001:DB8::7" })],
    ["an uncompressed IPv6 address", signed({ address: "2001:db8:0:0:0:0:0:7" })],
    ["an IPv4-mapped address", signed({ address: "::ffff:203.0.113.7" })],
    ["a leading zero", signed({ address: "203.0.113.07" })],
    ["a port", signed({ address: "203.0.113.7:443" })],
    ["brackets", signed({ address: "[2001:db8::7]" })],
    ["a zone", signed({ address: "fe80::1%eth0" })],
    ["two addresses", signed({ address: "203.0.113.7, 198.51.100.1" })],
    ["a name", signed({ address: "client.invalid" })],
    ["a timestamp with a leading zero", signed({ ts: `0${NOW_S}` })],
    ["a timestamp with a fraction", signed({ ts: `${NOW_S}.0` })],
    ["a missing address", { ...signed(), [EDGE_IP_HEADERS.address]: undefined }],
    ["a missing timestamp", { ...signed(), [EDGE_IP_HEADERS.timestamp]: undefined }],
    ["a missing signature", { ...signed(), [EDGE_IP_HEADERS.signature]: undefined }],
    ["a repeated header", { ...signed(), [EDGE_IP_HEADERS.address]: [CLIENT, CLIENT] }],
    [
      "a padded signature",
      { ...signed(), [EDGE_IP_HEADERS.signature]: `${signed()[EDGE_IP_HEADERS.signature]}=` },
    ],
  ])("ignores %s", (_name, headers, method) => {
    expect(signedClientIp(edgeRequest(headers, method), one, NOW_MS)).toBeNull();
  });

  it("refuses a signature that only differs in unused bits or in its alphabet", () => {
    const good = signed()[EDGE_IP_HEADERS.signature] ?? "";
    const last = good.at(-1) ?? "";
    const alias = String.fromCharCode(last.charCodeAt(0) + 1);
    for (const signature of [good.slice(0, -1) + alias, good.replace(/-/gu, "+")]) {
      if (signature === good) continue;
      const headers = { ...signed(), [EDGE_IP_HEADERS.signature]: signature };
      expect(signedClientIp(edgeRequest(headers), one, NOW_MS)).toBeNull();
    }
  });

  it("takes either key while one is rotated", () => {
    const both = keys(`${TEXT_02},${TEXT_01}`);
    expect(signedClientIp(edgeRequest(signed({ key: KEY_01 })), both, NOW_MS)).toBe(CLIENT);
    expect(signedClientIp(edgeRequest(signed({ key: KEY_02 })), both, NOW_MS)).toBe(CLIENT);
    const retired = keys(TEXT_02);
    expect(signedClientIp(edgeRequest(signed({ key: KEY_01 })), retired, NOW_MS)).toBeNull();
  });
});

function message(
  remote: string,
  headers: Record<string, string>,
  method = "GET",
  url = "/api/v1/session",
): IncomingMessage {
  const socket = new Socket();
  Object.defineProperty(socket, "remoteAddress", { value: remote });
  const request = new IncomingMessage(socket);
  request.method = method;
  request.url = url;
  request.headers = headers;
  return request;
}

async function layerIp(
  request: IncomingMessage,
  edge: EdgeIpKeys,
  trusted: TrustedProxies = parseTrustedProxies(PEER) ?? [],
) {
  await expect(clientIpLayer(trusted, edge, () => NOW_MS)(request)).resolves.toBe("next");
  return clientIpOf(request);
}

describe("clientIpLayer with DUCTURA_EDGE_IP_KEY", () => {
  const one = keys(TEXT_01);
  const forwarded = { "x-forwarded-for": "198.51.100.9" };

  it("a valid signature gives the signed address", async () => {
    expect(await layerIp(message(PEER, { ...forwarded, ...signed() }), one)).toBe(CLIENT);
    expect(await layerIp(message("198.51.100.200", signed()), one, [])).toBe(CLIENT);
  });

  it("a bad signature falls back to TRUSTED_PROXIES unchanged", async () => {
    const headers = { ...forwarded, ...signed({ key: KEY_02 }) };
    expect(await layerIp(message(PEER, headers), one)).toBe("198.51.100.9");
    expect(await layerIp(message("198.51.100.200", headers), one)).toBe("198.51.100.200");
  });

  it.each<[string, Record<string, string>, string?, string?]>([
    ["a stale timestamp", signed({ ts: String(NOW_S - 120) })],
    ["another path", signed(), "GET", "/api/v1/other"],
    ["another method", signed(), "POST"],
    ["a non-canonical address", signed({ address: "203.0.113.007" })],
  ])("%s falls back to the existing rules", async (_name, headers, method, url) => {
    const request = message(PEER, { ...forwarded, ...headers }, method, url);
    expect(await layerIp(request, one)).toBe("198.51.100.9");
  });

  it("without a key nothing changes", async () => {
    expect(await layerIp(message(PEER, { ...forwarded, ...signed() }), NO_EDGE_IP_KEYS)).toBe(
      "198.51.100.9",
    );
    const request = message(PEER, { ...forwarded, ...signed() });
    await clientIpLayer(parseTrustedProxies(PEER) ?? [])(request);
    expect(clientIpOf(request)).toBe("198.51.100.9");
  });

  it("rotation: both keys count, a removed key does not", async () => {
    const both = keys(`${TEXT_01},${TEXT_02}`);
    for (const key of [KEY_01, KEY_02]) {
      expect(await layerIp(message(PEER, signed({ key })), both)).toBe(CLIENT);
    }
    expect(await layerIp(message(PEER, signed({ key: KEY_01 })), keys(TEXT_02))).toBe(PEER);
  });
});
