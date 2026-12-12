import { describe, expect, it, vi } from "vitest";

import { createDeviceLabelReader } from "../database/index.ts";
import { createActionRecorder } from "../log/index.ts";
import { deviceLabel } from "../session/index.ts";
import { withDeviceLabel } from "./device-label.ts";

// KONZ-UREDJAJ-TRAJNI-SRV: which label an action record carries.
const TOKEN = "a".repeat(43);
const STORED = "0f1e2d3c-4b5a-8968-8776-655443322110";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("withDeviceLabel", () => {
  it("writes the stored label when the session has one", async () => {
    const write = vi.fn();
    withDeviceLabel(async () => STORED, TOKEN, write);
    await settle();
    expect(write).toHaveBeenCalledExactlyOnceWith(STORED);
  });

  it("falls back to the token's label for a session without one, or when the read fails", async () => {
    const write = vi.fn();
    withDeviceLabel(async () => null, TOKEN, write);
    withDeviceLabel(async () => Promise.reject(new Error("down")), TOKEN, write);
    await settle();
    expect(write.mock.calls).toStrictEqual([[deviceLabel(TOKEN)], [deviceLabel(TOKEN)]]);
    expect(deviceLabel(TOKEN)).not.toBe(STORED);
  });

  it("writes the token's label at once without a reader, and null without a token", () => {
    const write = vi.fn();
    withDeviceLabel(undefined, TOKEN, write);
    withDeviceLabel(async () => STORED, undefined, write);
    expect(write.mock.calls).toStrictEqual([[deviceLabel(TOKEN)], [null]]);
  });
});

describe("withDeviceLabel and the shutdown's drain", () => {
  const ROW = {
    actorKind: "account",
    actorId: "acc00000-0000-4000-8000-000000000001",
    actorRole: "operator",
    action: "sessions_viewed",
    subjectKind: "none",
    requestId: "0e0e0e0e-0000-4000-8000-000000000001",
  } as const;

  it("the drain waits for a label still being read, so its row is appended", async () => {
    const appended: (string | null | undefined)[] = [];
    const recorder = createActionRecorder({
      store: {
        append: async (row) => {
          appended.push(row.deviceLabel);
        },
      },
    });
    let answer!: (label: string | null) => void;
    const reader = () =>
      new Promise<string | null>((resolve) => {
        answer = resolve;
      });
    withDeviceLabel(
      reader,
      TOKEN,
      (label) => expect(recorder({ ...ROW, deviceLabel: label }).ok).toBe(true),
      recorder,
    );
    let drained = false;
    const done = recorder.drain().then(() => {
      drained = true;
    });
    await settle();
    // Without the hold the drain had nothing queued and ended here.
    expect(drained).toBe(false);
    answer(STORED);
    await done;
    expect(appended).toStrictEqual([STORED]);
  });

  it("holds a write that records later, also without a reader", async () => {
    const appended: (string | null | undefined)[] = [];
    const recorder = createActionRecorder({
      store: {
        append: async (row) => {
          appended.push(row.deviceLabel);
        },
      },
    });
    let go!: () => void;
    const later = new Promise<void>((resolve) => {
      go = resolve;
    });
    withDeviceLabel(
      undefined,
      TOKEN,
      (label) => later.then(() => expect(recorder({ ...ROW, deviceLabel: label }).ok).toBe(true)),
      recorder,
    );
    let drained = false;
    const done = recorder.drain().then(() => {
      drained = true;
    });
    await settle();
    expect(drained).toBe(false);
    go();
    await done;
    expect(appended).toStrictEqual([deviceLabel(TOKEN)]);
  });
});

describe("createDeviceLabelReader", () => {
  const over = (label: unknown) => {
    const seen: unknown[] = [];
    const withActor = (async (token: string, run: (tx: unknown) => Promise<unknown>) => {
      seen.push(token);
      return run({
        query: async (sql: string, values?: unknown[]) => {
          seen.push(sql, values);
          return { rows: [{ label }] };
        },
      });
    }) as never;
    return { read: createDeviceLabelReader(withActor), seen };
  };

  it("reads app.session_device_label() with the token only presented", async () => {
    const { read, seen } = over(STORED.toUpperCase());
    expect(await read(TOKEN)).toBe(STORED);
    expect(seen).toStrictEqual([TOKEN, "SELECT app.session_device_label() AS label", undefined]);
  });

  it("gives null for null or anything but a UUID", async () => {
    expect(await over(null).read(TOKEN)).toBeNull();
    expect(await over("not-a-uuid").read(TOKEN)).toBeNull();
    expect(await over(42).read(TOKEN)).toBeNull();
  });
});
