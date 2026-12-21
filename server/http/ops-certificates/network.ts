// OPR-CER-1-SRV: the only part that reaches the network: DNS lookups and one
// TLS handshake a host. It sends no request over the connection and changes
// nothing. Certificate validation stays on, so a certificate that fails it is
// reported by its reason and not read. createNetwork is the only export: the
// file imports node:tls and node:dns (scripts/lint-rules/dynamic-load.ts).
import { Resolver } from "node:dns/promises";
import { connect } from "node:tls";

import { failedHandshake, lookupOf, type Handshake, type Lookup, type Network } from "./rules.ts";

/** How long one lookup try or one handshake may take. */
const NETWORK_TIMEOUT_MS = 4000;
/** How long one lookup may take with every try and every name server. */
const LOOKUP_DEADLINE_MS = 10_000;

/** The answer of one lookup, or no answer at the deadline. */
async function lookup<T>(query: Promise<readonly T[]>): Promise<Lookup<T>> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<Lookup<T>>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false }), LOOKUP_DEADLINE_MS);
  });
  try {
    return await Promise.race([lookupOf(query), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function handshake(host: string): Promise<Handshake> {
  return new Promise((resolve) => {
    const socket = connect({ host, port: 443, servername: host });
    const done = (result: Handshake) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    // A deadline of the whole handshake, not of an idle socket.
    const timer = setTimeout(() => done(failedHandshake(undefined)), NETWORK_TIMEOUT_MS);
    socket.once("error", (error) => done(failedHandshake((error as { code?: unknown }).code)));
    socket.once("secureConnect", () => {
      const validTo = new Date(socket.getPeerCertificate().valid_to);
      done(Number.isNaN(validTo.getTime()) ? failedHandshake(undefined) : { ok: true, validTo });
    });
  });
}

export function createNetwork(): Network {
  const resolver = new Resolver({ timeout: NETWORK_TIMEOUT_MS, tries: 2 });
  return {
    async addresses(name) {
      const [four, six] = await Promise.all([
        lookup(resolver.resolve4(name)),
        lookup(resolver.resolve6(name)),
      ]);
      if (!four.ok || !six.ok) return { ok: false };
      return { ok: true, records: [...four.records, ...six.records] };
    },
    mail: (name) => lookup(resolver.resolveMx(name)),
    nameservers: (name) => lookup(resolver.resolveNs(name)),
    async txt(name) {
      const found = await lookup(resolver.resolveTxt(name));
      return found.ok ? { ok: true, records: found.records.map((r) => r.join("")) } : found;
    },
    handshake,
  };
}
