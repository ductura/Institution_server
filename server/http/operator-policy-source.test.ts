import { describe, expect, it, vi } from "vitest";

import type { WithActor } from "../database/index.ts";
import { createOperatorPolicyFor, operatorNetworkProblems } from "./operator-policy-source.ts";

describe("production operator policy configuration", () => {
  const unused: WithActor = async () => {
    throw new Error("database must not be called without configured operator networks");
  };

  it("keeps authority disconnected without explicit nonempty networks", () => {
    for (const env of [
      {},
      { OPERATOR_ALLOWED_NETWORKS: "" },
      { OPERATOR_ALLOWED_NETWORKS: "  " },
    ]) {
      expect(operatorNetworkProblems(env)).toEqual([]);
      expect(createOperatorPolicyFor({ withActor: unused }, env)).toEqual({});
    }
  });

  it("rejects malformed configuration by variable name without echoing the value", () => {
    const env = { OPERATOR_ALLOWED_NETWORKS: "invented-private-host.invalid/24" };
    expect(operatorNetworkProblems(env)).toEqual([
      "OPERATOR_ALLOWED_NETWORKS is not a list of addresses and CIDR ranges",
    ]);
    expect(() => createOperatorPolicyFor({ withActor: unused }, env)).toThrow(
      "OPERATOR_ALLOWED_NETWORKS is invalid",
    );
  });

  it("requires separate fresh membership and factor reads after network configuration", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ state: "unconfirmed" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ state: "confirmed" }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ state: "not_listed" }], rowCount: 1 });
    const withActor: WithActor = async (_token, run) => run({ query });
    const policy = createOperatorPolicyFor(
      { withActor },
      { OPERATOR_ALLOWED_NETWORKS: "127.0.0.1/32,::1/128" },
    );
    expect(policy.allowedNetworks?.()).toHaveLength(2);
    expect(await policy.operators?.("session-token")).toBe("listed");
    expect(await policy.secondFactor?.("session-token")).toBe("confirmed");
    expect(await policy.secondFactor?.("session-token")).toBe("not_listed");
    expect(query).toHaveBeenCalledTimes(3);
  });
});
