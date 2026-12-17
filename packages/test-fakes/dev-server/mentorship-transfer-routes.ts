import type { Handlers } from "./server.ts";
import type { Mentorship, State } from "./state.ts";

// NF-A-MENTOR-PRIJENOS-SRV: the transfer of a leaving mentor's work. Only an administrator
// previews and transfers; a person who is no account of the fake reads 404, as the server does.
// The fake keeps no committee and no course holder, so those lists stay empty. Each moved
// mentorship tells its student, who reads the notice from mentorship.mentor-changes.list.get.
// Keyed by the mentorships array, which a reset (POST /__lazni/ponovno) replaces, so a reset also
// forgets every notice.
type Notice = {
  id: string;
  kind: "mentor_changed";
  targetId: string;
  studentId: string;
  workType: Mentorship["workType"];
  mentorName: { givenName: string; familyName: string } | null;
  createdAt: string;
  readAt: null;
  archivedAt: null;
  snoozedUntil: null;
};
const NOTICES = new WeakMap<object, Notice[]>();
const noticesOf = (state: State): Notice[] => {
  const known = NOTICES.get(state.mentorships);
  if (known !== undefined) return known;
  const created: Notice[] = [];
  NOTICES.set(state.mentorships, created);
  return created;
};
const known = (state: State, id: string) => state.accounts.find((a) => a.id === id);

export const MENTORSHIP_TRANSFER_HANDLERS: Handlers = {
  "mentorship.transfer-preview.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const teacherId = params.teacherId.toLowerCase();
    if (known(state, teacherId) === undefined) return { error: "not_found" };
    const mentorships = state.mentorships
      .filter((m) => m.mentorId === teacherId)
      .map((m) => ({
        mentorshipId: m.id,
        workType: m.workType,
        startedAt: "2026-10-01T08:00:00.000Z",
      }));
    return { status: 200, body: { mentorships, committees: [], courses: [] } };
  },
  "mentorship.transfer.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const fromId = params.teacherId.toLowerCase();
    const toId = String(body.toTeacherId).toLowerCase();
    if (known(state, fromId) === undefined) return { error: "not_found" };
    if (toId === fromId || toId === account.id) return { error: "invalid_input" };
    const to = known(state, toId);
    if (to === undefined || !to.roles.includes("teacher")) return { error: "not_found" };
    const moved = state.mentorships.filter((m) => m.mentorId === fromId);
    if (moved.some((m) => m.studentId === toId)) return { error: "invalid_input" };
    if (moved.length === 0) {
      return { status: 200, body: { transferId: null, mentorships: 0, committees: 0 } };
    }
    const at = new Date().toISOString();
    // In place: the array stays the key of the notices and of the other fakes' state.
    state.mentorships.forEach((m, i) => {
      if (m.mentorId === fromId) state.mentorships[i] = { ...m, mentorId: toId };
    });
    const notices = noticesOf(state);
    for (const m of moved) {
      notices.push({
        id: crypto.randomUUID(),
        kind: "mentor_changed",
        targetId: m.id,
        studentId: m.studentId,
        workType: m.workType,
        mentorName: { givenName: to.givenName, familyName: to.familyName },
        createdAt: at,
        readAt: null,
        archivedAt: null,
        snoozedUntil: null,
      });
    }
    return {
      status: 200,
      body: { transferId: crypto.randomUUID(), mentorships: moved.length, committees: 0 },
    };
  },
  "mentorship.mentor-changes.list.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    const notifications = noticesOf(state)
      .filter((n) => n.studentId === account.id)
      .reverse()
      .slice(0, 50)
      .map(({ studentId: _student, ...notice }) => notice);
    return { status: 200, body: { notifications, nextBefore: null } };
  },
};
