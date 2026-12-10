// NF-O-ALARMI-SRV in the dev fake: the operator's board of alarms and
// incidents and the institutions' notices. The fake has no operator list, so
// an institution administrator stands in for the operator (as in
// infrastructure-permission-routes.ts), and every account belongs to the one
// invented institution. One open alarm and one open incident are there from
// the start, so the board is not empty. All values are invented.
import { randomUUID } from "node:crypto";

import type { Account, State } from "./state.ts";
import type { Handlers } from "./server.ts";

/** The one invented institution of the fake (as in ops-routes.ts). */
const FAKE_INSTITUTION = "00000000-0000-4000-8000-5e5500000001";
const NO_STORE = { "cache-control": "no-store" } as const;

const isOperator = (account: Account): boolean => account.roles.includes("institution_admin");
const sameOrigin = (site: string | undefined): boolean =>
  site === undefined || site === "same-origin";

type Incident = State["opsIncidents"][number];

export const OPS_ALARM_BOARD_HANDLERS: Handlers = {
  "ops.alarms.get": ({ state, account, header, query }) => {
    if (!sameOrigin(header("sec-fetch-site"))) return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const alarms = [...state.opsAlarms].sort(
      (a, b) =>
        Number(a.resolvedAt !== null) - Number(b.resolvedAt !== null) ||
        b.lastRaisedAt.localeCompare(a.lastRaisedAt),
    );
    return { status: 200, headers: NO_STORE, body: { alarms, truncated: false } };
  },
  "ops.alarm-acknowledgments.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    const alarm = state.opsAlarms.find((candidate) => candidate.alarmId === body.alarmId);
    if (alarm === undefined) return { error: "not_found" };
    const changed = alarm.acknowledgedAt === null;
    if (changed) {
      alarm.acknowledgedAt = now.toISOString();
      alarm.acknowledgedBy = account.id;
      state.opsJournal.push({
        entryId: randomUUID(),
        kind: "alarm_acknowledged",
        alarmId: alarm.alarmId,
        incidentId: null,
        state: null,
        note: null,
        publicMessage: null,
        operatorId: account.id,
        at: alarm.acknowledgedAt,
      });
    }
    return {
      status: 200,
      headers: NO_STORE,
      body: {
        alarmId: alarm.alarmId,
        acknowledgedAt: alarm.acknowledgedAt!,
        acknowledgedBy: alarm.acknowledgedBy!,
        changed,
      },
    };
  },
  "ops.incidents.get": ({ state, account, header, query }) => {
    if (!sameOrigin(header("sec-fetch-site"))) return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    return {
      status: 200,
      headers: NO_STORE,
      body: {
        incidents: [...state.opsIncidents].reverse().map((incident) => ({ ...incident })),
        journal: [...state.opsJournal].reverse().map((entry) => ({ ...entry })),
        truncated: false,
      },
    };
  },
  "ops.incidents.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    if (body.institutionId !== null && body.institutionId !== FAKE_INSTITUTION) {
      return { error: "not_found" };
    }
    if (body.alarmId !== null && !state.opsAlarms.some((alarm) => alarm.alarmId === body.alarmId)) {
      return { error: "not_found" };
    }
    const at = now.toISOString();
    const incident: Incident = {
      incidentId: randomUUID(),
      institutionId: body.institutionId,
      alarmId: body.alarmId,
      state: body.state,
      publicMessage: body.publicMessage,
      openedAt: at,
      updatedAt: at,
      resolvedAt: null,
    };
    state.opsIncidents.push(incident);
    state.opsJournal.push({
      entryId: randomUUID(),
      kind: "incident_opened",
      alarmId: null,
      incidentId: incident.incidentId,
      state: body.state,
      note: body.note,
      publicMessage: body.publicMessage,
      operatorId: account.id,
      at,
    });
    return { status: 200, headers: NO_STORE, body: { ...incident } };
  },
  "ops.incident-updates.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    const incident = state.opsIncidents.find(
      (candidate) => candidate.incidentId === body.incidentId,
    );
    if (incident === undefined) return { error: "not_found" };
    if (incident.resolvedAt !== null) return { error: "conflict" };
    const at = now.toISOString() < incident.updatedAt ? incident.updatedAt : now.toISOString();
    incident.state = body.state;
    incident.publicMessage = body.publicMessage;
    incident.updatedAt = at;
    incident.resolvedAt = body.state === "resolved" ? at : null;
    state.opsJournal.push({
      entryId: randomUUID(),
      kind: "incident_updated",
      alarmId: null,
      incidentId: incident.incidentId,
      state: body.state,
      note: body.note,
      publicMessage: body.publicMessage,
      operatorId: account.id,
      at,
    });
    return { status: 200, headers: NO_STORE, body: { ...incident } };
  },
  "platform.service-notices.get": ({ state, account, header, query, now }) => {
    if (!sameOrigin(header("sec-fetch-site"))) return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const notices = [...state.opsIncidents]
      .filter(
        (incident) =>
          incident.publicMessage !== null &&
          (incident.institutionId === null || incident.institutionId === FAKE_INSTITUTION) &&
          (incident.resolvedAt === null || incident.resolvedAt > since),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 50)
      .map((incident) => ({
        incidentId: incident.incidentId,
        everyone: incident.institutionId === null,
        state: incident.state,
        message: incident.publicMessage!,
        openedAt: incident.openedAt,
        updatedAt: incident.updatedAt,
        resolvedAt: incident.resolvedAt,
      }));
    return { status: 200, headers: NO_STORE, body: { notices } };
  },
};
