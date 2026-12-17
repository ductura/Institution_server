import { createOperatorSessionReader } from "../database/index.ts";
import { parseAllowedNetworks } from "../traffic/index.ts";

import type { Databases } from "./databases.ts";
import type { createLayers } from "./pipeline.ts";

type Env = Readonly<Record<string, string | undefined>>;
type Policy = Pick<
  Parameters<typeof createLayers>[0],
  "allowedNetworks" | "operators" | "secondFactor"
>;

/** Missing/blank keeps ops closed; malformed configuration refuses startup. */
export function operatorNetworkProblems(env: Env): string[] {
  return parseAllowedNetworks(env.OPERATOR_ALLOWED_NETWORKS ?? "") === null
    ? ["OPERATOR_ALLOWED_NETWORKS is not a list of addresses and CIDR ranges"]
    : [];
}

/** The production source: explicit networks and uncached database decisions. */
export function createOperatorPolicyFor(
  main: Pick<Databases["main"], "withActor">,
  env: Env,
): Policy {
  const networks = parseAllowedNetworks(env.OPERATOR_ALLOWED_NETWORKS ?? "");
  if (networks === null) throw new Error("OPERATOR_ALLOWED_NETWORKS is invalid");
  if (networks.length === 0) return {};
  const read = createOperatorSessionReader(main.withActor);
  return {
    allowedNetworks: () => networks,
    operators: async (token) => {
      const state = await read(token);
      return state === "confirmed" || state === "unconfirmed" ? "listed" : state;
    },
    // The second read also checks membership; a revocation between the two
    // reads answers not_listed and cannot reuse the first read's authority.
    secondFactor: read,
  };
}
