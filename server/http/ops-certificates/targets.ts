// OPR-CER-1-SRV: the closed set of names the operator's read asks about. None
// of it comes from a request, so no caller can point the server at a host.
import { isIP } from "node:net";

/** The platform's domain (docs/pogon/eposta-dns.md). */
export const PLATFORM_DOMAIN = "ductura.org";
/** The DKIM selectors of the legitimate senders of the domain. */
export const DKIM_SELECTORS = ["zmail"] as const;

export type Targets = {
  readonly domain: string;
  readonly tlsHosts: readonly string[];
  readonly dkimSelectors: readonly string[];
};

/** The domain, its www and the host of APP_ORIGIN when that is a public https name. */
export function targetsFor(appOrigin: string | null): Targets {
  const hosts = new Set([PLATFORM_DOMAIN, `www.${PLATFORM_DOMAIN}`]);
  if (appOrigin !== null && URL.canParse(appOrigin)) {
    const { protocol, hostname } = new URL(appOrigin);
    const named = hostname.includes(".") && !hostname.startsWith("[") && isIP(hostname) === 0;
    if (protocol === "https:" && named && !hostname.endsWith(".localhost")) hosts.add(hostname);
  }
  return { domain: PLATFORM_DOMAIN, tlsHosts: [...hosts], dkimSelectors: DKIM_SELECTORS };
}
