import { createEmailServiceFromEnv } from "../external/email/index.ts";
import { logEvent } from "../log/index.ts";
import { alarmNoticeProblems, alarmNoticeSettings } from "../settings/index.ts";

import { createAlarmNotifier, type AlarmNoticeTexts } from "./alarm-notifier.ts";
import { createAlarmTracker } from "./readiness-alarms.ts";
import { readinessAlarmWrites } from "./readiness-store.ts";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The readiness alarms of the running server (NF-O-ALARMI-DOJAVA-SRV): the same
 * in-app channel as readinessAlarms, plus the notice to the operators outside
 * the app, by mail. Addresses (ALARM_NOTICE_RECIPIENTS) and the window of one
 * round per alarm (ALARM_NOTICE_INTERVAL_MINUTES) come from `env` and nowhere
 * else. Nothing is mailed without addresses, or while the mail service is off
 * (no EMAIL_API_KEY and no provider transport); a refused setting stops the
 * start (alarmNoticeProblems in server.ts), so here it means no notice.
 * `texts` is the catalogue section `alarmNotice` (locales), passed by a file
 * that may read the catalogue.
 */
export function readinessAlarmsFor(env: Env, texts: AlarmNoticeTexts) {
  const settings =
    alarmNoticeProblems(env).length === 0
      ? alarmNoticeSettings(env)
      : { recipients: [], intervalMs: 0 };
  const notifier = createAlarmNotifier({
    mailer: createEmailServiceFromEnv(env),
    texts,
    recipients: settings.recipients,
    intervalMs: settings.intervalMs,
    onError: (kind, state, reason) =>
      logEvent("error", "ops_alarm_notice_failed", { kind, state, reason }),
  });
  const tracker = createAlarmTracker(
    readinessAlarmWrites.store,
    readinessAlarmWrites.onError,
    readinessAlarmWrites.reachable,
    Date.now,
    notifier,
  );
  return {
    observe: tracker.observe,
    /** Waits for the notice mails in progress (shutdown and tests). */
    drain: notifier.drain,
  };
}
