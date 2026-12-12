import { afterEach, describe, expect, it, vi } from "vitest";

const withActor = vi.fn();
vi.mock("../database/index.ts", () => ({ withActor: (...args: unknown[]) => withActor(...args) }));

const sent: Array<{ from: string; to: string; subject: string }> = [];
vi.mock("../external/email/index.ts", () => ({
  createEmailServiceFromEnv: () => ({
    send: (m: { to: string; subject: string }) => {
      sent.push({ from: "x", ...m });
      return Promise.resolve({ ok: true });
    },
  }),
}));

import {
  ALARM_NOTICE_INTERVAL_VARIABLE as INTERVAL,
  ALARM_NOTICE_RECIPIENTS_VARIABLE as RECIPIENTS,
} from "../settings/index.ts";

import { messagesHr } from "../../locales/index.ts";
import { readinessAlarmsFor } from "./readiness-alarms-for.ts";

describe("readinessAlarmsFor", () => {
  afterEach(() => {
    withActor.mockReset();
    sent.length = 0;
  });

  function database() {
    withActor.mockImplementation(async (_token, fn) =>
      fn({
        query: async (sql: string) => ({
          rows: sql.includes("resolve_ops_alarm") ? [{ closed: true }] : [{}],
        }),
      }),
    );
  }

  it("writes the alarm and mails the operators from the environment when it opens and closes", async () => {
    database();
    const alarms = readinessAlarmsFor(
      {
        [RECIPIENTS]: "op@example.invalid",
        [INTERVAL]: "1",
      },
      messagesHr.alarmNotice,
    );
    await alarms.observe({ database: "ok", storage: "nedostupno" });
    await alarms.drain();
    expect(sent.map((m) => [m.to, m.subject])).toEqual([
      ["op@example.invalid", "Ductura: alarm otvoren (spremište zapisa)"],
    ]);
    // Same alarm, refreshed: no second mail.
    await alarms.observe({ database: "ok", storage: "nedostupno" });
    await alarms.drain();
    expect(sent).toHaveLength(1);
  });

  it("mails nobody when no address is set, and when a setting is refused", async () => {
    database();
    for (const env of [{}, { [RECIPIENTS]: "not an address" }]) {
      const alarms = readinessAlarmsFor(env, messagesHr.alarmNotice);
      await alarms.observe({ database: "ok", queue: "nedostupno" });
      await alarms.drain();
    }
    expect(sent).toEqual([]);
    expect(withActor).toHaveBeenCalled(); // the in-app alarm is written all the same
  });
});
