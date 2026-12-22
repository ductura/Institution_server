import { expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { createStudioExchange } from "./index.ts";

function fixture(rows: unknown[]) {
  const query = vi.fn(async (_sql: string, _values?: readonly unknown[]) => ({
    rows,
    rowCount: rows.length,
  }));
  const withActor: WithActor = (token, work) => {
    expect(token).toBe("session");
    return work({ query } as ActorTransaction);
  };
  return { store: createStudioExchange(withRefs(withActor)), query };
}

it("reads the feed in the actor transaction for just the requested lane", async () => {
  const body = { items: [], candidates: [] };
  const { store, query } = fixture([{ feed: JSON.stringify(body) }]);
  expect(await store.get("session", "work", "portfolio")).toEqual({ status: "ok", body });
  expect(query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("get_studio_exchange($1, $2)"),
    ["work", "portfolio"],
  );
});

it("passes the exact command to the write RPC and returns only a confirmation", async () => {
  const body = { lane: "mentors", op: "approve", id: "proposal", revision: 3 };
  const { store, query } = fixture([{ saved: true, extra: "private" }]);
  expect(await store.write("session", "work", "mentors", body)).toEqual({
    status: "ok",
    body: { saved: true },
  });
  expect(query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("write_studio_exchange($1, $2, $3)"),
    ["work", "mentors", JSON.stringify(body)],
  );
});

it("sends the request key beside the command, not in it", async () => {
  const command = { op: "create", lane: "private", text: "Izmišljeni zapis." };
  const requestKey = "0f0e0d0c-0b0a-4000-8000-0000000000aa";
  const { store, query } = fixture([{ saved: true }]);
  expect(await store.write("session", "work", "private", { ...command, requestKey })).toEqual({
    status: "ok",
    body: { saved: true },
  });
  expect(query).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("write_studio_exchange_with_key($1, $2, $3, $4)"),
    ["work", "private", JSON.stringify(command), requestKey],
  );
});

it("fails closed on missing, duplicate or unreadable results", async () => {
  for (const rows of [
    [],
    [null],
    [{ feed: "{" }],
    [{ feed: 1 }],
    [{ feed: "{}" }, { feed: "{}" }],
  ]) {
    expect(await fixture(rows).store.get("session", "work", "audio")).toEqual({
      status: "unavailable",
    });
  }
  for (const rows of [[], [{ saved: false }], [{ saved: true }, { saved: true }]]) {
    expect(await fixture(rows).store.write("session", "work", "audio", {})).toEqual({
      status: "unavailable",
    });
  }
});

it.each([
  ["ZD401", "unauthenticated"],
  ["ZD403", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
  ["XX000", "unavailable"],
])("does not pass on database text for %s", async (code, status) => {
  const store = createStudioExchange(
    withRefs(async () => {
      throw Object.assign(new Error("private"), { code });
    }),
  );
  expect(await store.write("session", "work", "portfolio", {})).toEqual({ status });
});
