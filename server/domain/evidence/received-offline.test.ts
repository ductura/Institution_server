import { describe, expect, it } from "vitest";

import { isReceivedOffline, RECEIVED_OFFLINE_THRESHOLD_MS } from "./index.ts";

describe("isReceivedOffline (SRV-OFFLINE-OZNAKA)", () => {
  const recorded = "2026-12-13T10:00:00.000Z";

  it("keeps the threshold at five minutes, the value the view evidence.segment_arrival uses", () => {
    expect(RECEIVED_OFFLINE_THRESHOLD_MS).toBe(300_000);
  });

  it("does not mark a segment accepted in the same or the next minutes", () => {
    expect(isReceivedOffline(recorded, "2026-12-13T10:00:00.000Z")).toBe(false);
    expect(isReceivedOffline(recorded, "2026-12-13T10:01:59.999Z")).toBe(false);
  });

  it("does not mark a segment accepted exactly at the threshold, only above it", () => {
    expect(isReceivedOffline(recorded, "2026-12-13T10:05:00.000Z")).toBe(false);
    expect(isReceivedOffline(recorded, "2026-12-13T10:05:00.001Z")).toBe(true);
  });

  it("marks a segment that waited for the connection", () => {
    expect(isReceivedOffline(recorded, "2026-12-13T14:30:00.000Z")).toBe(true);
    expect(isReceivedOffline(recorded, "2026-12-15T09:00:00.000Z")).toBe(true);
  });

  it("never marks a segment whose device clock ran ahead of the server", () => {
    expect(isReceivedOffline("2026-12-13T11:00:00.000Z", "2026-12-13T10:00:00.000Z")).toBe(false);
  });

  it("fails closed to no mark for an unreadable time", () => {
    expect(isReceivedOffline("", "2026-12-13T14:30:00.000Z")).toBe(false);
    expect(isReceivedOffline(recorded, "not a time")).toBe(false);
    expect(isReceivedOffline("not a time", "not a time")).toBe(false);
  });
});
