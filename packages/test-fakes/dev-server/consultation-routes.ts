// The consultation records of a work on the dev fake server
// (work.consultation-records.get and .post, work.consultation-additions.post,
// SRV-1105): the student of the work and the teachers of its course read the
// same list (readerOf); since owner decision (1) of 23 Nov 2026 (SRV-MENTOR-1)
// only the teacher writes records and additions. A record names a revision
// of the same work (the fake keeps the current one, so 1 up to it); an empty
// topic or addition and a date that does not exist are refused. Records and
// additions are only added. The real rules are the functions of
// collaboration (list, create_consultation_record, add_consultation_addition).
// SRV-ED-ZAPISNIK-POTVRDA: the owner answers a record once (confirmed, or
// objected with a text), as collaboration.answer_consultation_record.
import type { Handlers } from "./server.ts";
import { readerOf, type State } from "./state.ts";
import { requestKeyOf } from "./request-key.ts";

// SRV-PREDANO-8: the teacher's confirmation of a record keeps a copy of it, as
// collaboration.confirm_consultation_record; the copy is never changed.
type Copy = {
  heldOn: string;
  heldAt: string | null;
  revision: number;
  topic: string;
  agreement: string;
  additions: { text: string; createdAt: string }[];
  tasks: { text: string; kind: string | null; dueOn: string | null }[];
  confirmedAt: string;
};
const COPIES = new WeakMap<State, Map<string, Copy>>();
const copiesOf = (state: State): Map<string, Copy> => {
  let copies = COPIES.get(state);
  if (copies === undefined) {
    copies = new Map();
    COPIES.set(state, copies);
  }
  return copies;
};

/** The nth id of a kind: 000000c0 for records, 000000c1 for additions (the fake counts, so a scenario can name the first). */
const idOf = (kind: 0 | 1, n: number): string =>
  `000000c${kind}-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** An instant on its whole minute (D-24). */
const minuteOf = (date: Date): string =>
  new Date(date.getTime() - (date.getTime() % 60_000)).toISOString();

function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    year >= 1 &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export const CONSULTATION_HANDLERS: Handlers = {
  "work.consultation-records.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) === null) {
      return { error: "not_found" };
    }
    const records = state.consultations
      .filter((record) => record.documentId === work.documentId)
      .sort((a, b) => a.heldOn.localeCompare(b.heldOn))
      .map(({ documentId: _work, authorId: _author, ...record }) => record);
    return { status: 200, body: { records } };
  },
  "work.consultation-records.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    // SRV-MENTOR-1, owner decision (1) of 23 Nov 2026: only the teacher of the work writes.
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    if (body.topic.trim() === "" || !isCalendarDate(body.heldOn) || body.revision > work.revision) {
      return { error: "invalid_input" };
    }
    // F4 wave 2 #2: the time it was held, at most 5 minutes ahead and within a
    // day of heldOn (as create_consultation_record_v2), kept as a whole minute.
    const heldAt = body.heldAt ?? null;
    const heldTime = heldAt === null ? null : Date.parse(heldAt);
    if (
      heldAt !== null &&
      heldTime !== null &&
      (!Number.isFinite(heldTime) ||
        heldTime > now.getTime() + 5 * 60_000 ||
        Math.abs(Date.parse(heldAt.slice(0, 10)) - Date.parse(body.heldOn)) > 86_400_000)
    ) {
      return { error: "invalid_input" };
    }
    const minute = heldTime === null ? null : minuteOf(new Date(heldTime));
    const key = requestKeyOf(state, account.id, "work.consultation-records.post", body.requestKey, [
      work.documentId,
      body.heldOn,
      body.revision,
      body.topic,
      body.agreement,
      minute,
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    const before = state.consultations.find((r) => r.id === key.outcomeId);
    if (before !== undefined) {
      const { id, heldOn, revision, topic, agreement, additions, heldAt, confirmation } = before;
      return {
        status: 201,
        body: { id, heldOn, revision, topic, agreement, additions, heldAt, confirmation },
      };
    }
    const record = {
      id: idOf(0, state.consultations.length + 1),
      heldOn: body.heldOn,
      revision: body.revision,
      topic: body.topic,
      agreement: body.agreement,
      additions: [],
      heldAt: minute,
      confirmation: null,
    };
    state.consultations.push({ documentId: work.documentId, authorId: account.id, ...record });
    key.remember(record.id);
    return { status: 201, body: record };
  },
  "work.consultation-additions.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    const record = state.consultations.find(
      (r) => r.id === params.recordId && r.documentId === work.documentId,
    );
    if (record === undefined) return { error: "not_found" };
    if (body.text.trim() === "") return { error: "invalid_input" };
    const key = requestKeyOf(
      state,
      account.id,
      "work.consultation-additions.post",
      body.requestKey,
      [work.documentId, record.id, body.text],
    );
    if (key.use === "other") return { error: "invalid_input" };
    const before = record.additions.find((a) => a.id === key.outcomeId);
    if (before !== undefined) return { status: 201, body: before };
    const addition = {
      id: idOf(1, state.consultations.reduce((sum, r) => sum + r.additions.length, 0) + 1),
      text: body.text,
      createdAt: minuteOf(now),
    };
    record.additions.push(addition);
    key.remember(addition.id);
    return { status: 201, body: addition };
  },
  "work.consultation-confirmation.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "owner") {
      return { error: "not_found" };
    }
    // A record the student wrote herself (before SRV-MENTOR-1) reads as a missing
    // one, as collaboration.answer_consultation_record.
    const record = state.consultations.find(
      (r) =>
        r.id === params.recordId && r.documentId === work.documentId && r.authorId !== account.id,
    );
    if (record === undefined) return { error: "not_found" };
    const objection = body.objection ?? null;
    const invalid =
      body.state === "confirmed"
        ? objection !== null
        : objection === null || objection.trim() === "";
    if (invalid) return { error: "invalid_input" };
    if (record.confirmation !== null) return { error: "conflict" };
    record.confirmation = { state: body.state, objection, answeredAt: minuteOf(now) };
    return { status: 201, body: record.confirmation };
  },
  "teacher.consultation-record-confirmation.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    const record = state.consultations.find(
      (r) => r.id === params.recordId && r.documentId === work.documentId,
    );
    if (record === undefined) return { error: "not_found" };
    const copies = copiesOf(state);
    if (copies.has(record.id)) return { error: "conflict" };
    const tasks = state.consultationTasks
      .filter((t) => t.recordId === record.id && t.documentId === work.documentId)
      .sort((a, b) => a.position - b.position)
      .map((t) => ({ text: t.text, kind: t.kind, dueOn: t.dueOn }));
    const copy: Copy = {
      heldOn: record.heldOn,
      heldAt: record.heldAt,
      revision: record.revision,
      topic: record.topic,
      agreement: record.agreement,
      additions: record.additions.map((a) => ({ text: a.text, createdAt: a.createdAt })),
      tasks,
      confirmedAt: minuteOf(now),
    };
    copies.set(record.id, copy);
    return {
      status: 201,
      body: {
        confirmedAt: copy.confirmedAt,
        additionCount: copy.additions.length,
        taskCount: copy.tasks.length,
      },
    };
  },
  "teacher.consultation-record-confirmations.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    const copies = copiesOf(state);
    const confirmations = state.consultations
      .filter((r) => r.documentId === work.documentId && copies.has(r.id))
      .sort((a, b) => a.heldOn.localeCompare(b.heldOn))
      .map((r) => {
        const copy = copies.get(r.id)!;
        return {
          recordId: r.id,
          confirmedAt: copy.confirmedAt,
          additionCount: copy.additions.length,
          taskCount: copy.tasks.length,
        };
      });
    return { status: 200, body: { confirmations } };
  },
  "teacher.consultation-minutes-export.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    const record = state.consultations.find(
      (r) => r.id === params.recordId && r.documentId === work.documentId,
    );
    const copy = record === undefined ? undefined : copiesOf(state).get(record.id);
    if (record === undefined || copy === undefined) return { error: "not_found" };
    const { confirmedAt, ...kept } = copy;
    return {
      status: 200,
      headers: {
        "content-disposition": `attachment; filename="zapisnik-konzultacija-${copy.heldOn}.json"`,
      },
      body: {
        format: "ductura.consultation-minutes.v1",
        work: work.documentId,
        recordId: record.id,
        ...kept,
        teacherConfirmedAt: confirmedAt,
        studentAnswer: record.confirmation,
      },
    };
  },
};
