// Out-of-app notice of operational alarms (NF-O-ALARMI-DOJAVA-SRV): who is
// told and how often. Both come from the environment and nowhere else; no
// address is ever in the repository. Only an own data property counts: an
// inherited key is as if unset and a getter is refused without being called.
// Problems name the variable, never its value (an address is personal data).
type Env = Readonly<Record<string, string | undefined>>;

export const ALARM_NOTICE_RECIPIENTS_VARIABLE = "ALARM_NOTICE_RECIPIENTS";
export const ALARM_NOTICE_INTERVAL_VARIABLE = "ALARM_NOTICE_INTERVAL_MINUTES";
export const ALARM_NOTICE_RECIPIENTS_MAX = 10;
export const ALARM_NOTICE_ADDRESS_MAX = 254;
export const DEFAULT_ALARM_NOTICE_INTERVAL_MINUTES = 15;
export const ALARM_NOTICE_INTERVAL_MIN_MINUTES = 1;
export const ALARM_NOTICE_INTERVAL_MAX_MINUTES = 1440;

// One address, no display name, no quoting: the same shape as the mail service accepts.
const ADDRESS =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const MINUTES = /^[1-9]\d{0,3}$/u;

export type AlarmNoticeSettings = {
  readonly recipients: readonly string[];
  readonly intervalMs: number;
};

/** The own value: undefined when unset, null when it is not a plain string. */
function ownValue(env: Env, name: string): string | null | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(env, name);
  if (descriptor === undefined) return undefined;
  const value: unknown = descriptor.value;
  return typeof value === "string" ? value : null;
}

function parseRecipients(value: string | null | undefined): string[] | null {
  if (value === undefined) return [];
  if (value === null) return null;
  if (value.trim() === "") return [];
  const parts = value.split(",").map((part) => part.trim());
  const valid =
    parts.length <= ALARM_NOTICE_RECIPIENTS_MAX &&
    parts.every((part) => part.length <= ALARM_NOTICE_ADDRESS_MAX && ADDRESS.test(part));
  if (!valid) return null;
  return [...new Set(parts.map((part) => part.toLowerCase()))];
}

function parseMinutes(value: string | null | undefined): number | null {
  if (value === undefined) return DEFAULT_ALARM_NOTICE_INTERVAL_MINUTES;
  if (value === null || !MINUTES.test(value)) return null;
  const minutes = Number(value);
  return minutes >= ALARM_NOTICE_INTERVAL_MIN_MINUTES &&
    minutes <= ALARM_NOTICE_INTERVAL_MAX_MINUTES
    ? minutes
    : null;
}

/** Problems of the two variables, by name only; empty when unset or usable. */
export function alarmNoticeProblems(env: Env): string[] {
  const problems: string[] = [];
  if (parseRecipients(ownValue(env, ALARM_NOTICE_RECIPIENTS_VARIABLE)) === null) {
    problems.push(
      `${ALARM_NOTICE_RECIPIENTS_VARIABLE} is not a list of up to ${ALARM_NOTICE_RECIPIENTS_MAX} comma-separated addresses`,
    );
  }
  if (parseMinutes(ownValue(env, ALARM_NOTICE_INTERVAL_VARIABLE)) === null) {
    problems.push(
      `${ALARM_NOTICE_INTERVAL_VARIABLE} is not a whole number from ${ALARM_NOTICE_INTERVAL_MIN_MINUTES} to ${ALARM_NOTICE_INTERVAL_MAX_MINUTES}`,
    );
  }
  return problems;
}

/** The settings; call only when alarmNoticeProblems is empty. No recipients means no notice. */
export function alarmNoticeSettings(env: Env): AlarmNoticeSettings {
  return Object.freeze({
    recipients: Object.freeze(
      parseRecipients(ownValue(env, ALARM_NOTICE_RECIPIENTS_VARIABLE)) ?? [],
    ),
    intervalMs:
      (parseMinutes(ownValue(env, ALARM_NOTICE_INTERVAL_VARIABLE)) ??
        DEFAULT_ALARM_NOTICE_INTERVAL_MINUTES) * 60_000,
  });
}
