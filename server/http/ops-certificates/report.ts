// OPR-CER-1-SRV: one answer of the operator's read, from what the network gives.
import { createPublicKey } from "node:crypto";

import {
  CERTIFICATE_WARN_DAYS,
  certificateOf,
  dkimOf,
  dmarcOf,
  spfOf,
  type Lookup,
  type Network,
} from "./rules.ts";
import type { Targets } from "./targets.ts";

/** The most records of one kind an answer lists; `truncated` says more exist. */
export const DNS_LIST_MAX = 32;

/** The size of a published RSA key in bits; null when it is not a readable one. */
function keyBits(publicKey: string | null): number | null {
  if (publicKey === null) return null;
  try {
    const key = createPublicKey({
      key: Buffer.from(publicKey, "base64"),
      format: "der",
      type: "spki",
    });
    return key.asymmetricKeyDetails?.modulusLength ?? null;
  } catch {
    return null;
  }
}

const records = <T>(found: Lookup<T>): readonly T[] => (found.ok ? found.records : []);

export async function certificatesReport(targets: Targets, network: Network, now: Date) {
  const { domain } = targets;
  const [certificates, addresses, mail, nameservers, txt, dmarc, dkim] = await Promise.all([
    Promise.all(
      targets.tlsHosts.map(async (host) => certificateOf(host, await network.handshake(host), now)),
    ),
    network.addresses(domain),
    network.mail(domain),
    network.nameservers(domain),
    network.txt(domain),
    network.txt(`_dmarc.${domain}`),
    Promise.all(
      targets.dkimSelectors.map(async (selector) => {
        const key = dkimOf(await network.txt(`${selector}._domainkey.${domain}`));
        const bits = keyBits(key.publicKey);
        // A p= that is no key is as useless to a receiver as a broken record.
        const state = key.state === "ok" && bits === null ? ("invalid" as const) : key.state;
        return { selector, state, keyBits: bits };
      }),
    ),
  ]);
  const lists = [records(addresses), records(mail), records(nameservers)];
  const answered = addresses.ok && mail.ok && nameservers.ok;
  return {
    checkedAt: now.toISOString(),
    warnDays: CERTIFICATE_WARN_DAYS,
    certificates,
    domain,
    dns: {
      // No address is a fault of the domain; an unanswered lookup is not.
      state: !answered
        ? ("unavailable" as const)
        : records(addresses).length === 0
          ? ("missing" as const)
          : ("ok" as const),
      addresses: records(addresses).slice(0, DNS_LIST_MAX),
      mail: [...records(mail)]
        .sort((a, b) => a.priority - b.priority)
        .slice(0, DNS_LIST_MAX)
        .map(({ priority, exchange }) => ({ priority, exchange })),
      nameservers: records(nameservers).slice(0, DNS_LIST_MAX),
      truncated: lists.some((list) => list.length > DNS_LIST_MAX),
    },
    spf: spfOf(txt),
    dmarc: dmarcOf(dmarc),
    dkim,
  };
}
