// Boundary tests only. Real signatures, HTTP and PostgreSQL are composed in
// tests/db/operator-oidc-webauthn.integration.test.ts.
import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { createConfirmWebAuthnSession, createOperatorSessionReader } from "./operator-session.ts";
import type { ActorTransaction, WithActor } from "./with-actor.ts";

const TOKEN = "A".repeat(43);
const CREDENTIAL = Buffer.from([1, 2, 3]);
const coded = (code: string) => Object.assign(new Error("invented database error"), { code });

function confirmation(rows: unknown[]) {
  const query = vi.fn(async () => ({ rows }));
  return { query, confirm: createConfirmWebAuthnSession({ query } as never) };
}

describe("verified WebAuthn confirmation adapter", () => {
  it("sends only the session hash, credential bytes and verified counter to the auth connection", async () => {
    const { query, confirm } = confirmation([{ confirmed: true }]);
    expect(await confirm(TOKEN, CREDENTIAL, 2 ** 32 - 1)).toEqual({ status: "used" });
    expect(query).toHaveBeenCalledWith(expect.any(String), [
      createHash("sha256").update(TOKEN).digest(),
      CREDENTIAL,
      "4294967295",
    ]);
    expect(JSON.stringify(query.mock.calls)).not.toContain(TOKEN);
  });

  it("rejects malformed tokens and counters before any database call", async () => {
    const { query, confirm } = confirmation([{ confirmed: true }]);
    for (const token of ["", "A".repeat(42), `${TOKEN}\n`])
      expect(await confirm(token, CREDENTIAL, 0)).toEqual({ status: "unauthenticated" });
    for (const counter of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 32])
      expect(await confirm(TOKEN, CREDENTIAL, counter)).toEqual({ status: "invalid" });
    expect(query).not.toHaveBeenCalled();
  });

  it.each([
    { rows: [] },
    { rows: [{ confirmed: null }] },
    { rows: [{ confirmed: false }] },
    { rows: [{ confirmed: "true" }] },
    { rows: [{}, {}] },
  ])("never accepts an absent, refused or malformed database answer: %j", async ({ rows }) => {
    expect(await confirmation(rows).confirm(TOKEN, CREDENTIAL, 0)).toEqual({
      status: "unavailable",
      reason: "use_malformed",
    });
  });

  it.each([
    ["ZD401", "unauthenticated"],
    ["ZD403", "forbidden"],
    ["ZD409", "counter_not_increased"],
    ["ZD422", "invalid"],
  ])("preserves the database refusal %s", async (code, status) => {
    const { query, confirm } = confirmation([]);
    query.mockRejectedValueOnce(coded(code));
    expect(await confirm(TOKEN, CREDENTIAL, 1)).toEqual({ status });
  });

  it("propagates a database fault so the HTTP boundary refuses availability", async () => {
    const { query, confirm } = confirmation([]);
    const error = coded("42501");
    query.mockRejectedValueOnce(error);
    await expect(confirm(TOKEN, CREDENTIAL, 1)).rejects.toBe(error);
  });
});

describe("operator session state adapter", () => {
  const reader = (answer: () => Promise<unknown[]>) => {
    const tokens: unknown[] = [];
    const withActor: WithActor = async (token, run) => {
      tokens.push(token);
      const tx: ActorTransaction = {
        async query() {
          const rows = await answer();
          return { rows: rows as never[], rowCount: rows.length };
        },
      };
      return run(tx);
    };
    return { tokens, read: createOperatorSessionReader(withActor) };
  };

  it("reads a fresh transaction after a previous confirmation and maps ended sessions", async () => {
    const answer = vi
      .fn<() => Promise<unknown[]>>()
      .mockResolvedValueOnce([{ state: "confirmed" }])
      .mockResolvedValueOnce([{ state: "not_listed" }])
      .mockRejectedValueOnce(coded("ZD401"));
    const { read, tokens } = reader(answer);
    expect(await read(TOKEN)).toBe("confirmed");
    expect(await read(TOKEN)).toBe("not_listed");
    expect(await read(TOKEN)).toBe("unauthenticated");
    expect(tokens).toEqual([TOKEN, TOKEN, TOKEN]);
  });

  it("treats unknown or duplicate answers as unavailable, and preserves database faults", async () => {
    for (const rows of [[], [{ state: "listed" }], [{ state: "toString" }], [{}, {}]])
      expect(await reader(async () => rows).read(TOKEN)).toBe("unavailable");
    const error = coded("57014");
    await expect(reader(async () => Promise.reject(error)).read(TOKEN)).rejects.toBe(error);
  });
});
