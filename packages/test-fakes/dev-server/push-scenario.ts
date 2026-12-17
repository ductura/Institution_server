import { readFileSync } from "node:fs";

// Reuse the contract's invented subscription in the dev server coverage tests.
// These bodies are never sent through a network.
export function pushSubscriptionScenario(method: "put" | "delete"): unknown {
  const file = new URL(
    `../../../server/contracts/vectors/push.subscription.${method}.json`,
    import.meta.url,
  );
  const { vectors } = JSON.parse(readFileSync(file, "utf8")) as {
    vectors: Array<{ kind: string; request: { body: unknown } }>;
  };
  const success = vectors.find((item) => item.kind === "success");
  if (!success) throw new Error("Missing subscription test vector");
  return success.request.body;
}
