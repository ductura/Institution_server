// OPR-CER-1-SRV: the real network port over mocked node:dns and node:tls, so
// no test looks up or connects to anything. Every name is invented.
import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createNetwork } from "./network.ts";

const dns = vi.hoisted(() => ({
  resolve4: vi.fn(),
  resolve6: vi.fn(),
  resolveMx: vi.fn(),
  resolveNs: vi.fn(),
  resolveTxt: vi.fn(),
}));
const connect = vi.hoisted(() => vi.fn());
const resolverOptions = vi.hoisted(() => vi.fn());
// The names node gives are not camelCase, so they are passed as strings.
vi.mock("node:dns/promises", () =>
  Object.fromEntries([
    [
      "Resolver",
      vi.fn(function resolver(options: unknown) {
        resolverOptions(options);
        return dns;
      }),
    ],
  ]),
);
vi.mock("node:tls", () => ({ connect }));

const HOST = "app.example.invalid";
const failure = (code: string) => Object.assign(new Error(code), { code });

function socket(validTo = "Mar  1 12:00:00 2027 GMT") {
  const made = Object.assign(new EventEmitter(), {
    destroy: vi.fn(),
    getPeerCertificate: () => Object.fromEntries([["valid_to", validTo]]),
  });
  connect.mockReturnValueOnce(made);
  return made;
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("the handshake", () => {
  it("reads the end of a valid certificate, with validation on, and closes", async () => {
    const made = socket();
    const result = createNetwork().handshake(HOST);
    made.emit("secureConnect");
    expect(await result).toEqual({ ok: true, validTo: new Date("2027-03-01T12:00:00.000Z") });
    expect(connect).toHaveBeenCalledWith({ host: HOST, port: 443, servername: HOST });
    expect(made.destroy).toHaveBeenCalled();
  });

  it("gives the reason of a failed validation", async () => {
    const made = socket();
    const result = createNetwork().handshake(HOST);
    made.emit("error", failure("CERT_HAS_EXPIRED"));
    expect(await result).toEqual({ ok: false, reason: "expired" });
  });

  it("is unreachable without a date and after the deadline", async () => {
    const garbled = socket("");
    const first = createNetwork().handshake(HOST);
    garbled.emit("secureConnect");
    expect(await first).toEqual({ ok: false, reason: "unreachable" });

    vi.useFakeTimers();
    const silent = socket();
    const second = createNetwork().handshake(HOST);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await second).toEqual({ ok: false, reason: "unreachable" });
    expect(silent.destroy).toHaveBeenCalled();
  });
});

describe("the lookups", () => {
  it("joins the strings of a TXT record and both address families", async () => {
    dns.resolveTxt.mockResolvedValueOnce([["v=DKIM1; p=QUJD", "REVG"]]);
    dns.resolve4.mockResolvedValueOnce(["192.0.2.10"]);
    dns.resolve6.mockRejectedValueOnce(failure("ENODATA"));
    const network = createNetwork();
    expect(await network.txt(HOST)).toEqual({ ok: true, records: ["v=DKIM1; p=QUJDREVG"] });
    expect(await network.addresses(HOST)).toEqual({ ok: true, records: ["192.0.2.10"] });
  });

  it("says no answer when one address family gives none", async () => {
    dns.resolve4.mockResolvedValueOnce(["192.0.2.10"]);
    dns.resolve6.mockRejectedValueOnce(failure("ESERVFAIL"));
    dns.resolveTxt.mockRejectedValueOnce(failure("ETIMEOUT"));
    const network = createNetwork();
    expect(await network.addresses(HOST)).toEqual({ ok: false });
    expect(await network.txt(HOST)).toEqual({ ok: false });
  });

  it("limits every try, and every lookup that never answers", async () => {
    vi.useFakeTimers();
    const network = createNetwork();
    expect(resolverOptions).toHaveBeenCalledWith({ timeout: 4000, tries: 2 });
    for (const query of Object.values(dns)) query.mockReturnValueOnce(new Promise(() => {}));
    const answers = Promise.all([
      network.addresses(HOST),
      network.mail(HOST),
      network.nameservers(HOST),
      network.txt(HOST),
    ]);
    const settled = vi.fn();
    void answers.then(settled);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toHaveBeenCalledWith(Array.from({ length: 4 }, () => ({ ok: false })));
  });

  it("leaves no timer behind an answer", async () => {
    vi.useFakeTimers();
    dns.resolveMx.mockResolvedValueOnce([]);
    dns.resolveNs.mockRejectedValueOnce(failure("ESERVFAIL"));
    const network = createNetwork();
    await Promise.all([network.mail(HOST), network.nameservers(HOST)]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
