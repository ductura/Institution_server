import type { OpsAlarmKind } from "../domain/ops/index.ts";

// NF-O-ALARMI-DOJAVA-SRV: the out-of-app notice of an alarm. One mail to each
// operator address when an alarm opens and one when it closes, at most one
// round of mails per alarm in intervalMs. A change that falls inside the
// window is not lost: the alarm's latest state is kept, and the round that is
// owed goes out on the first call after the window, with the state the alarm
// is in then. So an alarm that flaps sends one mail per window, never two
// that contradict each other, and a close that was held back still arrives.
// A mail names the kind of the alarm and the time, never a person, an
// institution, an address or an error text (PRODUCT 5).

/** The slice of the mail service the notice needs; the service has it. */
export type AlarmMailer = {
  send(message: { to: string; subject: string; text: string }): Promise<{ ok: boolean }>;
};

export type AlarmNoticeState = "opened" | "closed";

/** Told the kind, the state and the closed reason of a failed round, never the address. */
export type AlarmNoticeError = (
  kind: OpsAlarmKind,
  state: AlarmNoticeState,
  reason: "unavailable" | "gave_up",
) => void;

/** A state is tried this many rounds before it is dropped, so a mail service that stays off is not retried for ever. */
export const MAX_NOTICE_ATTEMPTS = 3;

/**
 * The words of a notice, as the catalogue has them (locales `alarmNotice`):
 * `{label}` in subject and body is the kind's name, `{time}` the time in UTC.
 * The caller passes them in: only a few files may read the catalogue.
 */
export type AlarmNoticeTexts = {
  readonly opened: { readonly subject: string; readonly body: string };
  readonly closed: { readonly subject: string; readonly body: string };
  readonly kind: {
    readonly readyDatabase: string;
    readonly readyStorage: string;
    readonly readyQueue: string;
    readonly readySigning: string;
  };
};

// The catalogue key of each kind's name (locales alarmNotice.kind).
const KIND_KEY: ReadonlyMap<OpsAlarmKind, keyof AlarmNoticeTexts["kind"]> = new Map([
  ["ready_database", "readyDatabase"],
  ["ready_storage", "readyStorage"],
  ["ready_queue", "readyQueue"],
  ["ready_signing", "readySigning"],
]);

/** The text of a notice: subject and body, in Croatian, from the closed kind and the time. */
export function alarmNoticeMessage(
  texts: AlarmNoticeTexts,
  kind: OpsAlarmKind,
  state: AlarmNoticeState,
  at: Date,
): { subject: string; text: string } {
  const label = texts.kind[KIND_KEY.get(kind) ?? "readyDatabase"];
  const fill = (template: string) =>
    template.replace("{label}", label).replace("{time}", at.toISOString());
  const chosen = state === "opened" ? texts.opened : texts.closed;
  return { subject: fill(chosen.subject), text: fill(chosen.body) };
}

type KindState = {
  desired: AlarmNoticeState | undefined;
  // When the alarm went into `desired`: the time the mail names, whenever it is sent.
  desiredAt: number;
  sent: AlarmNoticeState | undefined;
  lastRoundAt: number | undefined;
  attempts: number;
  inFlight: boolean;
};

export type AlarmNotifierOptions = {
  mailer: AlarmMailer;
  texts: AlarmNoticeTexts;
  /** Addresses from the environment; none means no notice. */
  recipients: readonly string[];
  /** The window of one round per alarm. */
  intervalMs: number;
  now?: () => number;
  onError?: AlarmNoticeError;
};

/**
 * Notices for one process. opened/closed record what the alarm now is and
 * settle() is called on every report so a held-back round goes out once the
 * window is over; neither ever rejects or waits for the mail. drain() waits
 * for the rounds in progress (shutdown and tests).
 */
export function createAlarmNotifier(options: AlarmNotifierOptions) {
  const { mailer, texts, recipients, intervalMs } = options;
  const now = options.now ?? Date.now;
  const onError = options.onError ?? (() => {});
  const states = new Map<OpsAlarmKind, KindState>();
  const running = new Set<Promise<void>>();

  function stateOf(kind: OpsAlarmKind): KindState {
    let s = states.get(kind);
    if (s === undefined) {
      s = {
        desired: undefined,
        desiredAt: 0,
        sent: undefined,
        lastRoundAt: undefined,
        attempts: 0,
        inFlight: false,
      };
      states.set(kind, s);
    }
    return s;
  }

  function report(kind: OpsAlarmKind, state: AlarmNoticeState, reason: "unavailable" | "gave_up") {
    try {
      onError(kind, state, reason);
    } catch {
      // The hook is only a report; its failure changes nothing.
    }
  }

  async function round(kind: OpsAlarmKind, s: KindState, state: AlarmNoticeState, since: number) {
    const { subject, text } = alarmNoticeMessage(texts, kind, state, new Date(since));
    let delivered = false;
    // Every address is tried even when an earlier one fails; one delivery is enough to count the round.
    for (const to of recipients) {
      try {
        if ((await mailer.send({ to, subject, text })).ok) delivered = true;
      } catch {
        // A throwing mailer is a failed delivery, nothing more.
      }
    }
    s.inFlight = false;
    if (delivered) {
      s.sent = state;
      s.attempts = 0;
    } else {
      s.attempts += 1;
      if (s.attempts >= MAX_NOTICE_ATTEMPTS) {
        s.sent = state;
        s.attempts = 0;
        report(kind, state, "gave_up");
      } else {
        report(kind, state, "unavailable");
      }
    }
  }

  function consider(kind: OpsAlarmKind): void {
    const s = states.get(kind);
    if (s === undefined || s.inFlight || recipients.length === 0) return;
    const state = s.desired;
    if (state === undefined || state === s.sent) return;
    // An alarm that was never announced and is already closed needs no notice.
    if (state === "closed" && s.sent === undefined) return;
    const at = now();
    if (s.lastRoundAt !== undefined && at - s.lastRoundAt < intervalMs) return;
    s.inFlight = true;
    s.lastRoundAt = at;
    const run = round(kind, s, state, s.desiredAt).finally(() => running.delete(run));
    running.add(run);
  }

  function record(kind: OpsAlarmKind, state: AlarmNoticeState): void {
    const s = stateOf(kind);
    if (s.desired !== state) {
      s.desired = state;
      s.desiredAt = now();
    }
    consider(kind);
  }

  return {
    opened: (kind: OpsAlarmKind) => record(kind, "opened"),
    closed: (kind: OpsAlarmKind) => record(kind, "closed"),
    settle(): void {
      for (const kind of [...states.keys()]) consider(kind);
    },
    async drain(): Promise<void> {
      while (running.size > 0) await Promise.all([...running]);
    },
  };
}
