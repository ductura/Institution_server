// ISTR-2-K3-POHRANA: day-addressed records through the institution router
// (gates P2 and P3) and in the in-memory store. Invented ids and records only.
import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { InMemoryEvidencePayloadStore } from "./in-memory-evidence-payload-store.ts";
import {
  InstitutionRoutedPayloadStore,
  type DomainPayloadStore,
} from "./institution-routed-payload-store.ts";

const FAK_A = "00000000-0000-4000-8000-00000000000a";
const FAK_B = "00000000-0000-4000-8000-00000000000b";
const GROUP = "evidence-daily-root" as const;
const DAY_KEY = createHash("sha256").update("izmisljeni-format\n2026-11-20").digest("hex");
const RECORD = JSON.stringify({ day: "2026-11-20", zapis: "izmišljen" });

type DomainFake = DomainPayloadStore & { identity: "verified" | "mismatch" };

/** A domain store whose day-addressed side is the in-memory store's. */
function domain(identity: "verified" | "mismatch" = "verified"): DomainFake {
  const memory = new InMemoryEvidencePayloadStore();
  return {
    identity,
    putImmutable: vi.fn(async () => ({ status: "invalid" as const })),
    readImmutable: vi.fn(async () => ({ status: "not_found" as const })),
    putDayAddressed: vi.fn((input) => memory.putDayAddressed(input)),
    readDayAddressed: vi.fn((input) => memory.readDayAddressed(input)),
    async verifyIdentity() {
      return { status: this.identity };
    },
  };
}

const put = (institutionId = FAK_A, canonicalPayload = RECORD) => ({
  institutionId,
  group: GROUP,
  dayKey: DAY_KEY,
  canonicalPayload,
});
const at = (institutionId = FAK_A) => ({ institutionId, group: GROUP, dayKey: DAY_KEY });

describe("InstitutionRoutedPayloadStore, day-addressed", () => {
  it("writes and reads in the institution's own domain only", async () => {
    const a = domain();
    const b = domain();
    const routed = new InstitutionRoutedPayloadStore(
      [
        { label: "fak-a-eu-1", institutionId: FAK_A, store: a },
        { label: "fak-b-eu-1", institutionId: FAK_B, store: b },
      ],
      vi.fn(),
    );
    expect(await routed.putDayAddressed(put())).toEqual({
      status: "stored",
      storageRef: `memory:v2/${FAK_A}/${GROUP}/${DAY_KEY}.json`,
    });
    expect(b.putDayAddressed).not.toHaveBeenCalled();
    const found = await routed.readDayAddressed(at());
    expect(found.status === "found" && new TextDecoder().decode(found.bytes)).toBe(RECORD);
    expect(await routed.readDayAddressed(at(FAK_B))).toEqual({ status: "not_found" });
    expect(b.readDayAddressed).toHaveBeenCalledOnce();
    expect(a.putImmutable).not.toHaveBeenCalled();
  });

  it("is unavailable without a domain, with a mismatched label or a store without the method", async () => {
    const warn = vi.fn();
    const lacking: DomainPayloadStore = {
      putImmutable: vi.fn(),
      readImmutable: vi.fn(),
      verifyIdentity: async () => ({ status: "verified" }),
    };
    const routed = new InstitutionRoutedPayloadStore(
      [
        { label: "fak-a-eu-1", institutionId: FAK_A, store: domain("mismatch") },
        { label: "fak-b-eu-1", institutionId: FAK_B, store: lacking },
      ],
      warn,
    );
    const unavailable = { status: "unavailable", reason: "storage_unavailable" };
    expect(await routed.putDayAddressed(put())).toEqual(unavailable);
    expect(await routed.readDayAddressed(at())).toEqual(unavailable);
    expect(await routed.putDayAddressed(put(FAK_B))).toEqual(unavailable);
    expect(await routed.readDayAddressed(at(FAK_B))).toEqual(unavailable);
    const unknown = "00000000-0000-4000-8000-00000000000c";
    expect(await routed.putDayAddressed(put(unknown))).toEqual(unavailable);
  });

  it("refuses an institution or group outside the allowed forms before choosing a domain", async () => {
    const a = domain();
    const routed = new InstitutionRoutedPayloadStore(
      [{ label: "fak-a-eu-1", institutionId: FAK_A, store: a }],
      vi.fn(),
    );
    expect(await routed.putDayAddressed(put("FAK-A"))).toEqual({ status: "invalid" });
    expect(await routed.putDayAddressed({ ...put(), group: "paket-1" as typeof GROUP })).toEqual({
      status: "invalid",
    });
    expect(await routed.readDayAddressed({ ...at(), group: "paket-1" as typeof GROUP })).toEqual({
      status: "unavailable",
      reason: "storage_unavailable",
    });
    expect(a.putDayAddressed).not.toHaveBeenCalled();
    expect(a.readDayAddressed).not.toHaveBeenCalled();
  });

  it("passes on a malformed or throwing domain answer only as unavailable", async () => {
    const a = domain();
    a.putDayAddressed = vi.fn(async () => ({ status: "stored" }) as never);
    a.readDayAddressed = vi.fn(async () => {
      throw new Error("kvar");
    });
    const routed = new InstitutionRoutedPayloadStore(
      [{ label: "fak-a-eu-1", institutionId: FAK_A, store: a }],
      vi.fn(),
    );
    const unavailable = { status: "unavailable", reason: "storage_unavailable" };
    expect(await routed.putDayAddressed(put())).toEqual(unavailable);
    expect(await routed.readDayAddressed(at())).toEqual(unavailable);
  });
});

describe("InMemoryEvidencePayloadStore, day-addressed", () => {
  it("keeps one record per institution and day key, never overwritten", async () => {
    const memory = new InMemoryEvidencePayloadStore();
    expect((await memory.putDayAddressed(put())).status).toBe("stored");
    // The shared group does not tie the key to the first institution.
    expect((await memory.putDayAddressed(put(FAK_B, "{}"))).status).toBe("stored");
    expect((await memory.putDayAddressed(put())).status).toBe("existing");
    expect(await memory.putDayAddressed(put(FAK_A, "{}"))).toEqual({ status: "conflict" });
    const found = await memory.readDayAddressed(at(FAK_B));
    expect(found.status === "found" && new TextDecoder().decode(found.bytes)).toBe("{}");
  });

  it("refuses a bad key or empty payload, and keeps records apart from payloads", async () => {
    const memory = new InMemoryEvidencePayloadStore();
    expect(await memory.putDayAddressed({ ...put(), dayKey: "2026-11-20" })).toEqual({
      status: "invalid",
    });
    expect(await memory.putDayAddressed(put(FAK_A, ""))).toEqual({ status: "invalid" });
    expect(await memory.readDayAddressed({ ...at(), dayKey: "x" })).toEqual({
      status: "unavailable",
      reason: "storage_request_invalid",
    });
    await memory.putDayAddressed(put());
    expect(memory.size).toBe(0);
    expect(await memory.readDayAddressed(at(FAK_B))).toEqual({ status: "not_found" });
  });
});
