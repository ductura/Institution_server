// POGON-CLOUDFLARE-PROXY-SRV (Ductus#2074 c.7859314505): the start is refused
// when TRUSTED_PROXIES names CLOUDFLARE_ENTRY while OPERATOR_ALLOWED_NETWORKS
// is not empty, unless DUCTURA_EDGE_IP_KEY is set. The operator networks
// decide on operatorIpOf (client-ip.ts), which never takes an address read
// past a Cloudflare range: behind Cloudflare only the address the edge
// signed (edge-ip.ts) can open an operator path, so without a key the list
// would close the operator paths to everyone. The line names the variables,
// never their values.
import { CLOUDFLARE_ENTRY } from "./client-ip.ts";
import { parseEdgeIpKeys } from "./edge-ip.ts";

/** The raw values of TRUSTED_PROXIES, OPERATOR_ALLOWED_NETWORKS and DUCTURA_EDGE_IP_KEY. */
export type CloudflareGuardInput = {
  readonly trustedProxies: string | undefined;
  readonly operatorNetworks: string | undefined;
  readonly edgeIpKey: string | undefined;
};

/** The one problem line of this rule; it names variables only. */
export const CLOUDFLARE_OPERATOR_PROBLEM =
  "TRUSTED_PROXIES with cloudflare and a non-empty OPERATOR_ALLOWED_NETWORKS need DUCTURA_EDGE_IP_KEY";

const namesCloudflare = (text: string | undefined): boolean =>
  (text ?? "").split(",").some((entry) => entry.trim() === CLOUDFLARE_ENTRY);

const hasEdgeIpKey = (text: string | undefined): boolean =>
  (parseEdgeIpKeys(text)?.length ?? 0) > 0;

/**
 * Empty when the combination is allowed. A blank OPERATOR_ALLOWED_NETWORKS
 * keeps the operator paths closed and is allowed; an unusable
 * DUCTURA_EDGE_IP_KEY counts as unset (its own line refuses the start too).
 */
export function cloudflareOperatorProblems(input: CloudflareGuardInput): string[] {
  if (!namesCloudflare(input.trustedProxies)) return [];
  if ((input.operatorNetworks ?? "").trim() === "") return [];
  return hasEdgeIpKey(input.edgeIpKey) ? [] : [CLOUDFLARE_OPERATOR_PROBLEM];
}
