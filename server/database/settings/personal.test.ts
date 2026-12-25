// POST-SRV-OSOBNO-TEMELJ: the personal settings adapter on a fake withActor.
// settings.set_value locks each key for the transaction, so the writes of a set
// run in key order whatever the order of the request (two sets naming the same
// keys in another order must not deadlock), while changed keeps the request's
// order. Every value is invented.
import { describe, expect, it } from "vitest";

import { readPersonalSettings, writePersonalSettings } from "./personal.ts";

const AT = new Date("2026-12-12T10:00:00.000Z");

function fakeWithActor(
  unchanged: ReadonlySet<string> = new Set(),
  allowFrom: unknown = null,
  locks: readonly unknown[] = [],
) {
  const written: string[] = [];
  const withActor = (async (_token: string, fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      async query(sql: string, values?: unknown[]) {
        if (sql.includes("set_value")) {
          const key = String(values?.[0]);
          written.push(key);
          return { rows: [{ change: unchanged.has(key) ? null : "1" }] };
        }
        if (sql.includes("read_institution_allow_from")) return { rows: [{ allowFrom }] };
        if (sql.includes("read_institution_locks")) return { rows: locks.map((key) => ({ key })) };
        return { rows: [{ key: "notifications.email", value: false, updated_at: AT }] };
      },
    })) as never;
  return { withActor, written };
}

describe("readPersonalSettings", () => {
  it("shows the institution's messages.allow_from and refuses a malformed answer", async () => {
    const read = await readPersonalSettings(fakeWithActor(new Set(), "staff").withActor, "t");
    const values = read.status === "read" ? read.values : [];
    expect(values.find(({ key }) => key === "messages.allow_from")).toMatchObject({
      value: "staff",
      source: "institution",
    });
    await expect(readPersonalSettings(fakeWithActor(new Set(), 7).withActor, "t")).rejects.toThrow(
      "malformed",
    );
  });

  it("shows the institution's lock and refuses a malformed answer", async () => {
    const { withActor } = fakeWithActor(new Set(), null, ["citation.style", "display.theme"]);
    const read = await readPersonalSettings(withActor, "t");
    const values = read.status === "read" ? read.values : [];
    expect(values.filter(({ bound }) => bound !== null)).toEqual([
      {
        key: "display.theme",
        value: "system",
        source: "institution",
        bound: { locked: true },
        updatedAt: null,
      },
    ]);
    const malformed = fakeWithActor(new Set(), null, [7]).withActor;
    await expect(readPersonalSettings(malformed, "t")).rejects.toThrow("malformed");
  });
});

describe("writePersonalSettings", () => {
  it("writes in key order and answers changed in the request's order", async () => {
    const { withActor, written } = fakeWithActor();
    const done = await writePersonalSettings(withActor, "t", [
      { key: "notifications.email", value: false },
      { key: "display.reduced_motion", value: true },
    ]);
    expect(written).toEqual(["display.reduced_motion", "notifications.email"]);
    expect(done).toMatchObject({
      status: "saved",
      changed: ["notifications.email", "display.reduced_motion"],
    });
  });

  it("leaves out a key whose row did not change", async () => {
    const { withActor } = fakeWithActor(new Set(["display.reduced_motion"]));
    const done = await writePersonalSettings(withActor, "t", [
      { key: "display.reduced_motion", value: true },
      { key: "notifications.email", value: false },
    ]);
    expect(done).toMatchObject({ status: "saved", changed: ["notifications.email"] });
  });

  it("turns the database's refusal into an outcome and throws any other error", async () => {
    const failing = (code: string) =>
      (async () => {
        throw Object.assign(new Error("refused"), { code });
      }) as never;
    const write = [{ key: "notifications.email", value: false }] as const;
    expect(await writePersonalSettings(failing("ZD409"), "t", write)).toEqual({
      status: "bound_crossed",
    });
    expect(await writePersonalSettings(failing("ZD422"), "t", write)).toEqual({
      status: "invalid",
    });
    expect(await writePersonalSettings(failing("ZD401"), "t", write)).toEqual({
      status: "unauthenticated",
    });
    await expect(writePersonalSettings(failing("40P01"), "t", write)).rejects.toThrow("refused");
  });
});
