import type { Handlers } from "./server.ts";
import { FILL_QUESTIONNAIRE_ID } from "./questionnaire-routes.ts";
import { setKnownNotificationIds, stateOf } from "./notification-archive-routes.ts";
import { IDS, type State } from "./state.ts";

export const DEMO_NOTIFICATION_ID = "00000000-0000-4000-8000-000000001701";
export const DEMO_REVISION_NOTIFICATION_ID = "00000000-0000-4000-8000-000000001711";
export const DEMO_MESSAGE_SLOT_NOTIFICATION_ID = "00000000-0000-4000-8000-000000001721";
export const DEMO_QUESTIONNAIRE_NOTIFICATION_ID = "00000000-0000-4000-8000-000000001731";
// SRV-OBAV-ARHIVA: the demo notifications whose archive and snooze the student may change.
setKnownNotificationIds([
  DEMO_NOTIFICATION_ID,
  DEMO_REVISION_NOTIFICATION_ID,
  DEMO_MESSAGE_SLOT_NOTIFICATION_ID,
  DEMO_QUESTIONNAIRE_NOTIFICATION_ID,
]);
const readAt = new WeakMap<State, string>();
const messageSlotReadAt = new WeakMap<State, string>();
const questionnaireReadAt = new WeakMap<State, string>();

export const NOTIFICATION_HANDLERS: Handlers = {
  "notifications.list.get": ({ account, state, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const owns = account.id === IDS.student;
    if (
      query.before !== undefined &&
      (!owns || query.before.toLowerCase() !== DEMO_NOTIFICATION_ID)
    )
      return { error: "not_found" };
    const notification = {
      id: DEMO_NOTIFICATION_ID,
      kind: "deadline_reminder" as const,
      targetId: IDS.assignment,
      createdAt: "2026-11-21T08:00:00.000Z",
      readAt: readAt.get(state) ?? null,
      ...stateOf(state, DEMO_NOTIFICATION_ID, now),
    };
    return {
      status: 200,
      body: {
        notifications: owns && query.before === undefined ? [notification] : [],
        nextBefore: null,
      },
    };
  },
  // SRV-1607: the work returned for revision, told to the student owner only.
  "notifications.returned-for-revision.list.get": ({ account, state, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const owns = account.id === IDS.student;
    if (
      query.before !== undefined &&
      (!owns || query.before.toLowerCase() !== DEMO_REVISION_NOTIFICATION_ID)
    )
      return { error: "not_found" };
    const notification = {
      id: DEMO_REVISION_NOTIFICATION_ID,
      targetId: IDS.assignment,
      documentId: IDS.document,
      comment: "Doradi uvod i ispravi navode.",
      revisionDueAt: "2026-12-15T12:00:00.000Z",
      createdAt: "2026-11-21T09:00:00.000Z",
      readAt: readAt.get(state) ?? null,
      ...stateOf(state, DEMO_REVISION_NOTIFICATION_ID, now),
    };
    return {
      status: 200,
      body: {
        notifications: owns && query.before === undefined ? [notification] : [],
        nextBefore: null,
      },
    };
  },
  // F4-MEN-R10-SRV: a new message and a slot waiting for an answer, told to the student here.
  "notifications.messages-and-slots.list.get": ({ account, state, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const owns = account.id === IDS.student;
    if (
      query.before !== undefined &&
      (!owns || query.before.toLowerCase() !== DEMO_MESSAGE_SLOT_NOTIFICATION_ID)
    )
      return { error: "not_found" };
    const notification = {
      id: DEMO_MESSAGE_SLOT_NOTIFICATION_ID,
      kind: "message_posted" as const,
      targetId: IDS.assignment,
      documentId: IDS.document,
      slotId: null,
      createdAt: "2026-11-26T09:00:00.000Z",
      readAt: messageSlotReadAt.get(state) ?? null,
      ...stateOf(state, DEMO_MESSAGE_SLOT_NOTIFICATION_ID, now),
    };
    return {
      status: 200,
      body: {
        notifications: owns && query.before === undefined ? [notification] : [],
        nextBefore: null,
      },
    };
  },
  // SRV-DS-OBAVIJESTI: a questionnaire of the course opened, told to the student here.
  "notifications.questionnaires.list.get": ({ account, state, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const owns = account.id === IDS.student;
    if (
      query.before !== undefined &&
      (!owns || query.before.toLowerCase() !== DEMO_QUESTIONNAIRE_NOTIFICATION_ID)
    )
      return { error: "not_found" };
    const notification = {
      id: DEMO_QUESTIONNAIRE_NOTIFICATION_ID,
      kind: "questionnaire_opened" as const,
      targetId: FILL_QUESTIONNAIRE_ID,
      courseId: IDS.course,
      createdAt: "2026-11-30T09:00:00.000Z",
      readAt: questionnaireReadAt.get(state) ?? null,
      ...stateOf(state, DEMO_QUESTIONNAIRE_NOTIFICATION_ID, now),
    };
    return {
      status: 200,
      body: {
        notifications: owns && query.before === undefined ? [notification] : [],
        nextBefore: null,
      },
    };
  },
  "notifications.read.post": ({ account, params, state, now }) => {
    if (account === null) return { error: "unauthorized" };
    const id = params.id.toLowerCase();
    // Each demo notification keeps its own read time; reading one never marks another.
    const store =
      id === DEMO_NOTIFICATION_ID
        ? readAt
        : id === DEMO_MESSAGE_SLOT_NOTIFICATION_ID
          ? messageSlotReadAt
          : id === DEMO_QUESTIONNAIRE_NOTIFICATION_ID
            ? questionnaireReadAt
            : undefined;
    if (account.id !== IDS.student || store === undefined) return { error: "not_found" };
    if (!store.has(state)) store.set(state, now.toISOString());
    return { status: 204 };
  },
};
