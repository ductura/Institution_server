import type { Handlers } from "./server.ts";
import type { Mentorship, State } from "./state.ts";

// NF-A-MENTOR-ZAMJENA-SRV: a mentor's temporary substitute. The mentor of a mentorship proposes
// another teacher for a period, an administrator confirms or declines, the mentor or an
// administrator may end it. The fake keeps no work rights; it answers what the routes promise: who
// sees which substitution and the student's notice after a confirmation. Keyed by the mentorships
// array, which a reset (POST /__lazni/ponovno) replaces, so a reset also forgets every record.
type Status = "pending" | "confirmed" | "declined" | "ended";
type SubstitutionRecord = {
  id: string;
  mentorshipId: string;
  mentorId: string;
  substituteId: string;
  startsAt: string;
  endsAt: string;
  status: Status;
  proposedAt: string;
  decidedAt: string | null;
  endedAt: string | null;
};
type Notice = {
  id: string;
  kind: "mentor_substitute";
  targetId: string;
  substitutionId: string;
  studentId: string;
  workType: Mentorship["workType"];
  createdAt: string;
};
type Store = { substitutions: SubstitutionRecord[]; notices: Notice[] };
const STORES = new WeakMap<object, Store>();
const storeOf = (state: State): Store => {
  const known = STORES.get(state.mentorships);
  if (known !== undefined) return known;
  const created: Store = { substitutions: [], notices: [] };
  STORES.set(state.mentorships, created);
  return created;
};
const DAY = 86_400_000;
const instant = (text: string): number => Date.parse(text);
const nameOf = (state: State, id: string) => {
  const found = state.accounts.find((a) => a.id === id);
  return found === undefined ? null : { givenName: found.givenName, familyName: found.familyName };
};
/** The state now: a confirmed substitution is scheduled, active or expired by the clock. */
const stateNow = (r: SubstitutionRecord, now: Date) => {
  if (r.status !== "confirmed") return r.status;
  if (now.getTime() < instant(r.startsAt)) return "scheduled" as const;
  return now.getTime() < instant(r.endsAt) ? ("active" as const) : ("expired" as const);
};
const overlaps = (a: SubstitutionRecord, startsAt: string, endsAt: string) =>
  (a.status === "pending" || a.status === "confirmed") &&
  instant(a.startsAt) < instant(endsAt) &&
  instant(startsAt) < instant(a.endsAt);

/** For the dev fake's scenarios: an invented substitution of the seeded mentorship. */
export function seedSubstitution(
  state: State,
  id: string,
  status: "pending" | "confirmed",
  substituteId: string,
): void {
  const mentorship = state.mentorships[0];
  if (mentorship === undefined) throw new Error("no mentorship to substitute in");
  const store = storeOf(state);
  const at = "2026-12-10T09:00:00.000Z";
  store.substitutions.push({
    id,
    mentorshipId: mentorship.id,
    mentorId: mentorship.mentorId,
    substituteId,
    startsAt: "2026-12-21T08:00:00.000Z",
    endsAt: "2027-01-08T08:00:00.000Z",
    status,
    proposedAt: at,
    decidedAt: status === "confirmed" ? at : null,
    endedAt: null,
  });
  if (status === "confirmed") {
    store.notices.push({
      id: crypto.randomUUID(),
      kind: "mentor_substitute",
      targetId: mentorship.id,
      substitutionId: id,
      studentId: mentorship.studentId,
      workType: mentorship.workType,
      createdAt: at,
    });
  }
}

export const MENTOR_SUBSTITUTION_HANDLERS: Handlers = {
  "mentorship.substitution.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const mentorship = state.mentorships.find((m) => m.id === params.mentorshipId.toLowerCase());
    if (mentorship === undefined || mentorship.mentorId !== account.id) {
      return { error: "not_found" };
    }
    const substituteId = String(body.substituteId).toLowerCase();
    const substitute = state.accounts.find((a) => a.id === substituteId);
    if (substitute === undefined || !substitute.roles.includes("teacher")) {
      return { error: "not_found" };
    }
    const startsAt = String(body.startsAt);
    const endsAt = String(body.endsAt);
    const span = instant(endsAt) - instant(startsAt);
    if (substituteId === mentorship.mentorId || substituteId === mentorship.studentId) {
      return { error: "invalid_input" };
    }
    if (!(span > 0) || span > 366 * DAY) return { error: "invalid_input" };
    const store = storeOf(state);
    if (
      store.substitutions.some(
        (r) => r.mentorshipId === mentorship.id && overlaps(r, startsAt, endsAt),
      )
    ) {
      return { error: "conflict" };
    }
    const id = crypto.randomUUID();
    store.substitutions.push({
      id,
      mentorshipId: mentorship.id,
      mentorId: mentorship.mentorId,
      substituteId,
      startsAt: new Date(instant(startsAt)).toISOString(),
      endsAt: new Date(instant(endsAt)).toISOString(),
      status: "pending",
      proposedAt: new Date().toISOString(),
      decidedAt: null,
      endedAt: null,
    });
    return { status: 201, body: { substitutionId: id, status: "pending" } };
  },
  "mentorship.substitutions.get": ({ state, account, now }) => {
    if (account === null) return { error: "unauthorized" };
    const admin = account.roles.includes("institution_admin");
    const substitutions = [...storeOf(state).substitutions]
      .reverse()
      .flatMap((r) => {
        const mentorship = state.mentorships.find((m) => m.id === r.mentorshipId);
        if (mentorship === undefined) return [];
        const confirmed = r.status === "confirmed" || r.status === "ended";
        const part = admin
          ? ("admin" as const)
          : r.mentorId === account.id
            ? ("mentor" as const)
            : r.substituteId === account.id && confirmed && r.decidedAt !== null
              ? ("substitute" as const)
              : mentorship.studentId === account.id && confirmed && r.decidedAt !== null
                ? ("student" as const)
                : null;
        if (part === null) return [];
        return [
          {
            substitutionId: r.id,
            part,
            mentorshipId: r.mentorshipId,
            assignmentId: part === "admin" ? null : mentorship.assignmentId,
            studentId: part === "admin" ? null : mentorship.studentId,
            workType: mentorship.workType,
            mentorId: r.mentorId,
            mentorName: nameOf(state, r.mentorId),
            substituteId: r.substituteId,
            substituteName: nameOf(state, r.substituteId),
            startsAt: r.startsAt,
            endsAt: r.endsAt,
            status: stateNow(r, now),
            proposedAt: r.proposedAt,
            decidedAt: r.decidedAt,
            endedAt: r.endedAt,
          },
        ];
      })
      .slice(0, 200);
    return { status: 200, body: { substitutions } };
  },
  "mentorship.substitution-decision.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const store = storeOf(state);
    const found = store.substitutions.find((r) => r.id === params.substitutionId.toLowerCase());
    if (found === undefined) return { error: "not_found" };
    if (found.status !== "pending") return { error: "conflict" };
    const at = now.toISOString();
    if (body.decision === "decline") {
      found.status = "declined";
      found.decidedAt = at;
      return { status: 200, body: { substitutionId: found.id, status: "declined" } };
    }
    const mentorship = state.mentorships.find((m) => m.id === found.mentorshipId);
    if (mentorship === undefined) return { error: "not_found" };
    found.status = "confirmed";
    found.decidedAt = at;
    store.notices.push({
      id: crypto.randomUUID(),
      kind: "mentor_substitute",
      targetId: mentorship.id,
      substitutionId: found.id,
      studentId: mentorship.studentId,
      workType: mentorship.workType,
      createdAt: at,
    });
    const status = stateNow(found, now);
    return {
      status: 200,
      body: { substitutionId: found.id, status: status === "expired" ? "active" : status },
    };
  },
  "mentorship.substitution-end.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const found = storeOf(state).substitutions.find(
      (r) => r.id === params.substitutionId.toLowerCase(),
    );
    const admin = account.roles.includes("institution_admin");
    if (found === undefined || (!admin && found.mentorId !== account.id)) {
      return { error: "not_found" };
    }
    const current = stateNow(found, now);
    if (current !== "pending" && current !== "scheduled" && current !== "active") {
      return { error: "conflict" };
    }
    found.status = "ended";
    found.endedAt = now.toISOString();
    return { status: 200, body: { substitutionId: found.id, status: "ended" } };
  },
  "mentorship.substitute-notices.list.get": ({ state, account, now }) => {
    if (account === null) return { error: "unauthorized" };
    const store = storeOf(state);
    const notifications = [...store.notices]
      .reverse()
      .filter((n) => n.studentId === account.id)
      .slice(0, 50)
      .flatMap((n) => {
        const r = store.substitutions.find((s) => s.id === n.substitutionId);
        if (r === undefined) return [];
        return [
          {
            id: n.id,
            kind: n.kind,
            targetId: n.targetId,
            workType: n.workType,
            createdAt: n.createdAt,
            substituteName: nameOf(state, r.substituteId),
            startsAt: r.startsAt,
            endsAt: r.endsAt,
            status: stateNow(r, now),
            readAt: null,
            archivedAt: null,
            snoozedUntil: null,
          },
        ];
      });
    return { status: 200, body: { notifications, nextBefore: null } };
  },
};
