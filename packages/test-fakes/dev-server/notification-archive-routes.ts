// SRV-OBAV-ARHIVA: the archive, the snooze and the muted kinds of notifications in the dev fake
// server. Only the recipient changes the state: the student of the demo notifications, and the
// student of an opened mentorship its notice (SRV-OBAV-ARHIVA-MENTOR); anybody else and an unknown
// id read 404. A snooze must lie in the next 30 days (422 otherwise). The lists
// in notification-routes.ts give each notification's state with stateOf.
import type { Handlers } from "./server.ts";
import { IDS, type State } from "./state.ts";

export const NOTIFICATION_KIND_ORDER = [
  "comment_posted",
  "assignment_version",
  "submission_recorded",
  "course_handover",
  "deadline_reminder",
  "returned_for_revision",
  "mentorship_opened",
  "message_posted",
  "slot_requested",
  "slot_proposed",
  "questionnaire_opened",
] as const;
/** NF-N-OBAV-SRV: every kind, the teacher's work events at the end (notifications.muted-kinds-all.*). */
export const NOTIFICATION_KIND_ORDER_ALL = [
  ...NOTIFICATION_KIND_ORDER,
  "submission_received",
  "revision_sent",
  "mentorship_requested",
] as const;
type Kind = (typeof NOTIFICATION_KIND_ORDER_ALL)[number];
const PUBLISHED: ReadonlySet<string> = new Set(NOTIFICATION_KIND_ORDER);
const SNOOZE_MAX_MS = 30 * 24 * 60 * 60 * 1000;

type NotificationState = { archivedAt: string | null; snoozedUntil: string | null };
const STATES = new WeakMap<State, Map<string, NotificationState>>();
const MUTED = new WeakMap<State, Map<string, Kind[]>>();

function statesOf(state: State): Map<string, NotificationState> {
  let map = STATES.get(state);
  if (map === undefined) {
    map = new Map();
    STATES.set(state, map);
  }
  return map;
}

function mutedOf(state: State): Map<string, Kind[]> {
  let map = MUTED.get(state);
  if (map === undefined) {
    map = new Map();
    MUTED.set(state, map);
  }
  return map;
}

/** The state of a demo notification as the lists give it; a passed snooze reads as null. */
export function stateOf(state: State, id: string, now: Date = new Date()): NotificationState {
  const found = statesOf(state).get(id) ?? { archivedAt: null, snoozedUntil: null };
  const snoozed = found.snoozedUntil !== null && Date.parse(found.snoozedUntil) > now.getTime();
  return { archivedAt: found.archivedAt, snoozedUntil: snoozed ? found.snoozedUntil : null };
}

let knownIds: ReadonlySet<string> = new Set();
let knownTeacherIds: ReadonlySet<string> = new Set();
/** NF-N-OBAV-SRV: the demo work-event notifications of the teacher (set by notification-routes.ts). */
export function setKnownTeacherNotificationIds(ids: readonly string[]): void {
  knownTeacherIds = new Set(ids);
}
/** The demo notifications whose state may change (set by notification-routes.ts). */
export function setKnownNotificationIds(ids: readonly string[]): void {
  knownIds = new Set(ids);
}

type OwnerCheck = (state: State, accountId: string, id: string) => boolean;
const ownerChecks: OwnerCheck[] = [];
/**
 * NF-N-PRIGOVOR-SRV: a module that keeps notifications of its own per state (the assessment
 * objections) tells who owns them, so their recipient may archive, snooze and restore them.
 */
export function addNotificationOwnerCheck(check: OwnerCheck): void {
  ownerChecks.push(check);
}

/**
 * The caller's own notification: a demo one of the student, or (SRV-OBAV-ARHIVA-MENTOR) the notice
 * of a mentorship opened for the caller, as notifications.mentorship-opened.list.get gives it.
 */
const own = (account: { id: string } | null, id: string, state: State) =>
  account !== null &&
  ((account.id === IDS.student && knownIds.has(id)) ||
    (account.id === IDS.teacher && knownTeacherIds.has(id)) ||
    ownerChecks.some((check) => check(state, account.id, id)) ||
    state.mentorshipOpenings.some(
      (opening) =>
        opening.notificationId === id &&
        state.mentorships.some((m) => m.id === opening.mentorshipId && m.studentId === account.id),
    ));

export const NOTIFICATION_ARCHIVE_HANDLERS: Handlers = {
  "notifications.archive.post": ({ account, params, state, now }) => {
    if (account === null) return { error: "unauthorized" };
    const id = params.id.toLowerCase();
    if (!own(account, id, state)) return { error: "not_found" };
    const current = statesOf(state).get(id) ?? { archivedAt: null, snoozedUntil: null };
    if (current.archivedAt === null)
      statesOf(state).set(id, { ...current, archivedAt: now.toISOString() });
    return { status: 204 };
  },
  "notifications.restore.post": ({ account, params, state }) => {
    if (account === null) return { error: "unauthorized" };
    const id = params.id.toLowerCase();
    if (!own(account, id, state)) return { error: "not_found" };
    statesOf(state).delete(id);
    return { status: 204 };
  },
  "notifications.snooze.post": ({ account, params, body, state, now }) => {
    if (account === null) return { error: "unauthorized" };
    const id = params.id.toLowerCase();
    if (!own(account, id, state)) return { error: "not_found" };
    const until = new Date(body.until);
    const ahead = until.getTime() - now.getTime();
    if (!Number.isFinite(ahead) || ahead <= 0 || ahead > SNOOZE_MAX_MS)
      return { error: "invalid_input" };
    const current = statesOf(state).get(id) ?? { archivedAt: null, snoozedUntil: null };
    statesOf(state).set(id, { ...current, snoozedUntil: until.toISOString() });
    return { status: 204 };
  },
  // The published pair neither shows nor drops the newer kinds; the -all pair covers every kind.
  "notifications.muted-kinds.get": ({ account, state }) => {
    if (account === null) return { error: "unauthorized" };
    const kinds = (mutedOf(state).get(account.id) ?? []).filter(
      (kind): kind is (typeof NOTIFICATION_KIND_ORDER)[number] => PUBLISHED.has(kind),
    );
    return { status: 200, body: { kinds } };
  },
  "notifications.muted-kinds.put": ({ account, body, state }) => {
    if (account === null) return { error: "unauthorized" };
    const wanted: readonly string[] = body.kinds;
    if (new Set(wanted).size !== wanted.length) return { error: "invalid_input" };
    const kinds = NOTIFICATION_KIND_ORDER.filter((kind) => wanted.includes(kind));
    if (kinds.length !== wanted.length) return { error: "invalid_input" };
    const kept = (mutedOf(state).get(account.id) ?? []).filter((kind) => !PUBLISHED.has(kind));
    mutedOf(state).set(
      account.id,
      NOTIFICATION_KIND_ORDER_ALL.filter(
        (kind) => (kinds as readonly string[]).includes(kind) || kept.includes(kind),
      ),
    );
    return { status: 200, body: { kinds } };
  },
  "notifications.muted-kinds-all.get": ({ account, state }) => {
    if (account === null) return { error: "unauthorized" };
    return { status: 200, body: { kinds: mutedOf(state).get(account.id) ?? [] } };
  },
  "notifications.muted-kinds-all.put": ({ account, body, state }) => {
    if (account === null) return { error: "unauthorized" };
    const wanted: readonly string[] = body.kinds;
    if (new Set(wanted).size !== wanted.length) return { error: "invalid_input" };
    const kinds = NOTIFICATION_KIND_ORDER_ALL.filter((kind) => wanted.includes(kind));
    if (kinds.length !== wanted.length) return { error: "invalid_input" };
    mutedOf(state).set(account.id, kinds);
    return { status: 200, body: { kinds } };
  },
};
