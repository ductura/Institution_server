import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { afterAll, describe, expect, it, vi } from "vitest";

import { opsCertificatesGet } from "../../contracts/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { CERTIFICATES_CACHE_MS, createOpsCertificatesRouteFor } from "./index.ts";
import { certificatesReport, DNS_LIST_MAX } from "./report.ts";
import { failedHandshake, lookupOf, type Network } from "./rules.ts";
import { targetsFor } from "./targets.ts";

// OPR-CER-1-SRV: GET /api/v1/ops/certificates behind the real step 8 of the
// pipeline, with a fake network: no test looks up or connects to anything.
// Every name, key and token is invented.
const PATH = "/api/v1/ops/certificates";
const TOKEN = "izmisljeni-token-operatera-0000000000000001";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://app.example.invalid";
const NOW = new Date("2026-12-21T12:00:00.000Z");
const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KEY = publicKey.export({ type: "spki", format: "der" }).toString("base64");

const records = <T>(...found: T[]) => Promise.resolve({ ok: true as const, records: found });

function fakeNetwork(overrides: Partial<Network> = {}): Network {
  return {
    addresses: () => records("192.0.2.10"),
    mail: () =>
      records(
        { priority: 20, exchange: "mx2.example.invalid" },
        { priority: 10, exchange: "mx.example.invalid" },
      ),
    nameservers: () => records("ns1.example.invalid"),
    txt: (name) =>
      name.startsWith("_dmarc.")
        ? records("v=DMARC1; p=none")
        : name.includes("._domainkey.")
          ? records(`v=DKIM1; k=rsa; p=${KEY}`)
          : records("v=spf1 include:mail.example.invalid ~all"),
    handshake: (host) =>
      Promise.resolve(
        host.startsWith("www.")
          ? { ok: false, reason: "expired" }
          : { ok: true, validTo: new Date("2027-01-10T12:00:00.000Z") },
      ),
    ...overrides,
  };
}

const currentActor = vi.fn(async (token: string) =>
  token === TOKEN
    ? { userId: "0b9f6a2e-4c1d-4e8a-9f3b-5a6c7d8e9f01", institutionId: null }
    : { userId: null, institutionId: null },
);
const servers: Running[] = [];
afterAll(async () => {
  await Promise.all(servers.map(async (running) => running.close()));
});

async function start(network: Network, now = () => NOW, confirmed = true): Promise<Running> {
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({
      expectedOrigin: ORIGIN,
      operators: async () => "listed",
      ...(confirmed ? { secondFactor: async () => "confirmed" as const } : {}),
    }),
    databases: createDatabases(),
    routes: [
      createOpsCertificatesRouteFor({ actorReader: { currentActor } }, ORIGIN, { network, now }),
    ],
  });
  servers.push(running);
  return running;
}

const get = (server: Running, path = PATH, headers: Record<string, string> = { cookie: COOKIE }) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, { headers });

describe("ops.certificates.get", () => {
  it("200: certificates of the server's own hosts and the records of the domain", async () => {
    const response = await get(await start(fakeNetwork()));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const expiring = { state: "expiring", validTo: "2027-01-10T12:00:00.000Z", daysLeft: 20 };
    expect(await response.json()).toEqual({
      checkedAt: NOW.toISOString(),
      warnDays: 30,
      certificates: [
        { host: "ductura.org", ...expiring },
        { host: "www.ductura.org", state: "expired", validTo: null, daysLeft: null },
        { host: "app.example.invalid", ...expiring },
      ],
      domain: "ductura.org",
      dns: {
        state: "ok",
        addresses: ["192.0.2.10"],
        mail: [
          { priority: 10, exchange: "mx.example.invalid" },
          { priority: 20, exchange: "mx2.example.invalid" },
        ],
        nameservers: ["ns1.example.invalid"],
        truncated: false,
      },
      spf: { state: "ok", record: "v=spf1 include:mail.example.invalid ~all" },
      dmarc: { state: "ok", policy: "none" },
      dkim: [{ selector: "zmail", state: "ok", keyBits: 2048 }],
    });
  });

  it("asks only the names of the server's configuration, whatever the request says", async () => {
    const evil = "evil.example.invalid";
    const asked: string[] = [];
    const base = fakeNetwork();
    const seen =
      <T>(read: (name: string) => T) =>
      (name: string): T => {
        asked.push(name);
        return read(name);
      };
    const server = await start({
      addresses: seen(base.addresses),
      mail: seen(base.mail),
      nameservers: seen(base.nameservers),
      txt: seen(base.txt),
      handshake: seen(base.handshake),
    });
    const response = await get(server, PATH, {
      cookie: `${COOKIE}; host=${evil}`,
      forwarded: `host=${evil};proto=https`,
      origin: `https://${evil}`,
      referer: `https://${evil}/`,
      "x-forwarded-host": evil,
      "x-original-host": evil,
    });
    expect(response.status).toBe(200);
    expect(new Set(asked)).toEqual(
      new Set([
        "ductura.org",
        "www.ductura.org",
        "app.example.invalid",
        "_dmarc.ductura.org",
        "zmail._domainkey.ductura.org",
      ]),
    );
    expect(JSON.stringify(await response.json())).not.toContain(evil);
  });

  it("keeps one answer for a minute, then asks again", async () => {
    let time = NOW.getTime();
    const handshake = vi.fn(fakeNetwork().handshake);
    const server = await start(fakeNetwork({ handshake }), () => new Date(time));
    await get(server);
    time += CERTIFICATES_CACHE_MS - 1;
    await get(server);
    expect(handshake).toHaveBeenCalledTimes(3);
    time += 1;
    await get(server);
    expect(handshake).toHaveBeenCalledTimes(6);
  });

  it("503 when the check fails, and the failure is not kept", async () => {
    let fail = true;
    const server = await start(
      fakeNetwork({
        nameservers: () => (fail ? Promise.reject(new Error("izmisljeno")) : records()),
      }),
    );
    expect((await get(server)).status).toBe(503);
    fail = false;
    expect((await get(server)).status).toBe(200);
  });

  it("401, 403, 422 and 404 reach no network", async () => {
    const handshake = vi.fn(fakeNetwork().handshake);
    const server = await start(fakeNetwork({ handshake }));
    const unconfirmed = await start(fakeNetwork({ handshake }), () => NOW, false);
    expect((await get(server, PATH, {})).status).toBe(401);
    const old = "__Host-ductus_session=izmisljeni-token-zatvoren-000000000000000";
    expect((await get(server, PATH, { cookie: old })).status).toBe(401);
    const cross = { cookie: COOKIE, "sec-fetch-site": "cross-site" };
    expect((await get(server, PATH, cross)).status).toBe(403);
    expect((await get(unconfirmed)).status).toBe(403);
    expect((await get(server, `${PATH}?host=evil.example.invalid`)).status).toBe(422);
    expect((await get(server, `${PATH}/x`)).status).toBe(404);
    expect(handshake).not.toHaveBeenCalled();
  });

  it("every vector answers as recorded and its body matches the contract", () => {
    const { vectors } = JSON.parse(
      readFileSync(
        new URL("../../contracts/vectors/ops.certificates.get.json", import.meta.url),
        "utf8",
      ),
    ) as { vectors: { response: { status: number; body: unknown } }[] };
    expect(vectors.map((v) => v.response.status)).toEqual([200, 401, 403, 422, 503]);
    expect(Value.Check(opsCertificatesGet.responses[0]!.body!, vectors[0]!.response.body)).toBe(
      true,
    );
  });
});

describe("the report", () => {
  const targets = targetsFor(null);

  it("says unavailable, not missing, when a name server gives no answer", async () => {
    const none = () => Promise.resolve({ ok: false as const });
    const report = await certificatesReport(
      targets,
      fakeNetwork({ addresses: none, txt: none }),
      NOW,
    );
    expect(report.dns.state).toBe("unavailable");
    expect(report.spf.state).toBe("unavailable");
    expect(report.dkim).toEqual([{ selector: "zmail", state: "unavailable", keyBits: null }]);
  });

  it("says missing without an address, and says a long list is cut", async () => {
    const report = await certificatesReport(
      targets,
      fakeNetwork({
        addresses: () => records<string>(),
        nameservers: () =>
          records(...Array.from({ length: DNS_LIST_MAX + 1 }, (_, i) => `ns${i}.example.invalid`)),
      }),
      NOW,
    );
    expect(report.dns.state).toBe("missing");
    expect(report.dns.nameservers).toHaveLength(DNS_LIST_MAX);
    expect(report.dns.truncated).toBe(true);
  });

  it("calls a p= that is no key invalid", async () => {
    const report = await certificatesReport(
      targets,
      fakeNetwork({ txt: () => records("v=DKIM1; p=QUJD") }),
      NOW,
    );
    expect(report.dkim).toEqual([{ selector: "zmail", state: "invalid", keyBits: null }]);
  });
});

describe("the targets and the network's answers", () => {
  it.each([
    [null],
    ["http://app.example.invalid"],
    ["https://localhost:8000"],
    ["https://app.localhost"],
    ["https://192.0.2.1"],
    ["https://[2001:db8::1]"],
    ["nije adresa"],
    ["https://ductura.org"],
  ])("asks only the domain and its www for APP_ORIGIN %s", (origin) => {
    expect(targetsFor(origin).tlsHosts).toEqual(["ductura.org", "www.ductura.org"]);
  });

  it.each([
    ["CERT_HAS_EXPIRED", "expired"],
    ["ERR_TLS_CERT_ALTNAME_INVALID", "name_mismatch"],
    ["DEPTH_ZERO_SELF_SIGNED_CERT", "untrusted"],
    ["ECONNREFUSED", "unreachable"],
    [undefined, "unreachable"],
  ])("a handshake error %s is %s", (code, reason) => {
    expect(failedHandshake(code)).toEqual({ ok: false, reason });
  });

  it("reads no record from ENODATA and ENOTFOUND, and no answer from the rest", async () => {
    const failing = (code: string) =>
      lookupOf(Promise.reject(Object.assign(new Error(), { code })));
    expect(await failing("ENODATA")).toEqual({ ok: true, records: [] });
    expect(await failing("ENOTFOUND")).toEqual({ ok: true, records: [] });
    expect(await failing("ETIMEOUT")).toEqual({ ok: false });
  });
});
