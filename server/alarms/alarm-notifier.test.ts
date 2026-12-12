import { describe, expect, it, vi } from "vitest";

import { messagesHr } from "../../locales/index.ts";
import { createFakeEmailTransport } from "../../test-support/fake-email/index.ts";
import { createEmailService } from "../external/email/index.ts";

import { alarmNoticeMessage, createAlarmNotifier, MAX_NOTICE_ATTEMPTS } from "./alarm-notifier.ts";

const MIN = 60_000;
const OPERATORS = ["op1@example.invalid", "op2@example.invalid"];

function setup(overrides: { recipients?: readonly string[]; intervalMs?: number } = {}) {
  const transport = createFakeEmailTransport();
  let t = 1_800_000_000_000;
  const onError = vi.fn();
  const notifier = createAlarmNotifier({
    mailer: createEmailService(transport),
    texts: messagesHr.alarmNotice,
    recipients: overrides.recipients ?? OPERATORS,
    intervalMs: overrides.intervalMs ?? 15 * MIN,
    now: () => t,
    onError,
  });
  return {
    transport,
    notifier,
    onError,
    advance: (ms: number) => (t += ms),
    subjects: () => transport.outbox().map((m) => m.subject),
  };
}

describe("alarm notifier", () => {
  it("mails every operator when an alarm opens and when it closes", async () => {
    const { notifier, transport, advance } = setup();
    notifier.opened("ready_database");
    await notifier.drain();
    expect(transport.outbox().map((m) => [m.to, m.subject])).toEqual([
      ["op1@example.invalid", "Ductura: alarm otvoren (baza podataka)"],
      ["op2@example.invalid", "Ductura: alarm otvoren (baza podataka)"],
    ]);
    advance(16 * MIN);
    notifier.closed("ready_database");
    await notifier.drain();
    expect(
      transport
        .outbox()
        .slice(2)
        .map((m) => m.subject),
    ).toEqual([
      "Ductura: alarm zatvoren (baza podataka)",
      "Ductura: alarm zatvoren (baza podataka)",
    ]);
  });

  it("sends at most one round per alarm in the window and holds the latest state back", async () => {
    const { notifier, subjects, advance } = setup();
    notifier.opened("ready_queue");
    await notifier.drain();
    advance(2 * MIN);
    notifier.closed("ready_queue");
    notifier.settle();
    await notifier.drain();
    expect(subjects()).toHaveLength(2); // only the opening round
    advance(14 * MIN);
    notifier.settle(); // 16 min after the first round: the close is owed
    await notifier.drain();
    expect(subjects().slice(2)).toEqual([
      "Ductura: alarm zatvoren (pozadinski poslovi)",
      "Ductura: alarm zatvoren (pozadinski poslovi)",
    ]);
    advance(60 * MIN);
    notifier.settle();
    await notifier.drain();
    expect(subjects()).toHaveLength(4);
  });

  it("sends nothing for a flap that ends where the last mail said", async () => {
    const { notifier, subjects, advance } = setup();
    notifier.opened("ready_signing");
    await notifier.drain();
    advance(MIN);
    notifier.closed("ready_signing");
    advance(MIN);
    notifier.opened("ready_signing");
    advance(30 * MIN);
    notifier.settle();
    await notifier.drain();
    expect(subjects()).toHaveLength(2);
  });

  it("throttles each alarm on its own", async () => {
    const { notifier, subjects } = setup();
    notifier.opened("ready_database");
    notifier.opened("ready_storage");
    await notifier.drain();
    expect([...subjects()].sort()).toEqual([
      "Ductura: alarm otvoren (baza podataka)",
      "Ductura: alarm otvoren (baza podataka)",
      "Ductura: alarm otvoren (spremište zapisa)",
      "Ductura: alarm otvoren (spremište zapisa)",
    ]);
  });

  it("sends nothing without recipients, and nothing for a close that was never announced", async () => {
    const none = setup({ recipients: [] });
    none.notifier.opened("ready_database");
    await none.notifier.drain();
    expect(none.transport.outbox()).toEqual([]);
    const quiet = setup();
    quiet.notifier.closed("ready_database");
    await quiet.notifier.drain();
    expect(quiet.transport.outbox()).toEqual([]);
  });

  it("retries a failed round after the window, gives up after the attempt limit and never throws", async () => {
    const { notifier, transport, onError, advance } = setup({ recipients: [OPERATORS[0]!] });
    transport.failWith("unavailable");
    notifier.opened("ready_database");
    await notifier.drain();
    for (let i = 1; i < MAX_NOTICE_ATTEMPTS; i += 1) {
      advance(15 * MIN);
      notifier.settle();
      await notifier.drain();
    }
    expect(onError.mock.calls.map((c) => c[2])).toEqual(["unavailable", "unavailable", "gave_up"]);
    transport.failWith(null);
    advance(60 * MIN);
    notifier.settle();
    await notifier.drain();
    expect(transport.outbox()).toEqual([]); // dropped, not retried for ever
  });

  it("counts a round as sent when one address answers and a throwing mailer as failed", async () => {
    const calls: string[] = [];
    const notifier = createAlarmNotifier({
      mailer: {
        send: (m) => {
          calls.push(m.to);
          if (m.to === "a@example.invalid") throw new Error("boom");
          return Promise.resolve({ ok: true });
        },
      },
      texts: messagesHr.alarmNotice,
      recipients: ["a@example.invalid", "b@example.invalid"],
      intervalMs: MIN,
      now: () => 1,
    });
    notifier.opened("ready_database");
    await notifier.drain();
    notifier.settle();
    await notifier.drain();
    expect(calls).toEqual(["a@example.invalid", "b@example.invalid"]);
  });

  it("names the time of the change in a held-back mail, not the time it is sent", async () => {
    const { notifier, transport, advance } = setup();
    notifier.opened("ready_database");
    await notifier.drain();
    advance(MIN);
    const closedAt = new Date(1_800_000_000_000 + MIN).toISOString();
    notifier.closed("ready_database");
    advance(20 * MIN);
    notifier.settle();
    await notifier.drain();
    const last = transport.outbox().at(-1);
    expect(last?.text).toContain(closedAt);
  });

  it("names only the kind and the time in a message", () => {
    const { subject, text } = alarmNoticeMessage(
      messagesHr.alarmNotice,
      "ready_signing",
      "opened",
      new Date("2026-12-12T10:00:00Z"),
    );
    expect(subject).toBe("Ductura: alarm otvoren (potpisivanje zapisa)");
    expect(text).toContain("2026-12-12T10:00:00.000Z");
    expect(text).not.toMatch(/@|https?:/);
  });
});
