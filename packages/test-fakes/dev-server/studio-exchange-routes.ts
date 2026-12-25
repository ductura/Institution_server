// In-memory counterpart of 20261223870000_studio_exchange.sql.
// The authenticated account chooses neither its role nor its side in a pair.
import { randomUUID } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";
import { isClip } from "../../../server/contracts/index.ts";
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";
import { taughtWork } from "./teacher-routes.ts";

type Feed = Operations["work.studio-exchange.get"]["success"]["body"];
type Item = Feed["items"][number];
type Lane = Item["lane"];
type Entry = { author: string; partner?: string; item: Item };

const storage = new WeakMap<State, Map<string, Entry[]>>();

function context(state: State, account: Account, documentId: string, lane: Lane) {
  const work = state.works.find((w) => w.documentId === documentId);
  if (!work) return;
  const assignment = state.assignments.find((a) => a.id === work.assignmentId);
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  if (!course) return;
  const student = account.id === work.studentId;
  if (student) {
    if (
      lane === "mentors" ||
      !account.roles.includes("student") ||
      !course.studentIds.includes(account.id)
    )
      return;
  } else if (lane === "private" || !taughtWork(state, account, documentId)) return;
  const teachers =
    lane === "mentors"
      ? state.accounts.filter(
          (a) =>
            a.id !== work.studentId &&
            (a.id === course.holderId || course.teacherIds?.includes(a.id)) &&
            taughtWork(state, a, documentId),
        )
      : [];
  if (lane === "mentors" && !teachers.some((t) => t.id === account.id)) return;
  const candidates = teachers
    .filter((t) => t.id !== account.id)
    .map((t) => ({ id: t.id, name: [t.givenName, t.familyName].join(" ").trim() || "Nastavnik" }));
  const key = JSON.stringify([work.assignmentId, work.studentId, documentId, lane]);
  if (!storage.has(state)) storage.set(state, new Map());
  const byWork = storage.get(state)!;
  if (!byWork.has(key)) byWork.set(key, []);
  const entries = byWork.get(key)!;
  function visible({ author, partner, item }: Entry): Item | undefined {
    if (item.lane === "private") return student && author === account.id ? item : undefined;
    if (item.lane === "portfolio") return item;
    if (item.lane === "audio")
      return student || author === account.id ? { ...item, own: !student } : undefined;
    if (account.id !== author && account.id !== partner) return;
    const lead = author === account.id;
    const other = candidates.find((c) => c.id === (lead ? partner : author));
    if (other) return { ...item, side: lead ? "lead" : "second", otherName: other.name };
  }
  return { student, candidates, entries, visible };
}

export const STUDIO_EXCHANGE_HANDLERS: Handlers = {
  "work.studio-exchange.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const scope = context(state, account, params.documentId, params.lane);
    if (!scope) return { error: "not_found" };
    const items = scope.entries.map(scope.visible).filter((entry): entry is Item => !!entry);
    return { status: 200, body: { candidates: scope.candidates, items } };
  },
  "work.studio-exchange.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (
      body.lane !== params.lane ||
      Object.entries(body).some(
        ([field, value]) =>
          typeof value === "string" &&
          (field === "audio"
            ? !isClip(value)
            : (!value.trim() && field !== "note") ||
              /[\p{Cs}\p{Cc}]/u.test(value.replace(/[\t\n\r]/gu, ""))),
      )
    )
      return { error: "invalid_input" };
    const scope = context(state, account, params.documentId, params.lane);
    if (
      !scope ||
      (body.lane === "audio" && scope.student) ||
      (body.lane === "portfolio" && scope.student === (body.op === "feedback"))
    )
      return { error: "not_found" };
    const { entries, candidates, visible } = scope;
    if (body.op === "create") {
      const { requestKey, ...content } = body;
      const key = requestKeyOf(state, account.id, "work.studio-exchange.post", requestKey, [
        params.documentId,
        params.lane,
        content,
      ]);
      if (key.use === "other") return { error: "conflict" };
      if (key.use === "repeat") return { status: 200, body: { saved: true } };
      const base = { id: randomUUID(), revision: 1 };
      const author = account.id;
      if (entries.length >= (body.lane === "audio" ? 5 : 100)) return { error: "conflict" };
      if (body.lane === "portfolio") {
        const { lane, period, skill, text } = body;
        entries.unshift({ author, item: { ...base, lane, period, skill, text, feedback: "" } });
      } else if (body.lane === "private") {
        const { lane, period, skill, text } = body;
        entries.unshift({ author, item: { ...base, lane, period, skill, text } });
      } else if (body.lane === "audio") {
        const { lane, nodeId, quote, note, audio } = body;
        entries.unshift({ author, item: { ...base, lane, nodeId, quote, note, audio, own: true } });
      } else {
        const { lane, nodeId, quote, topic, lead, otherId } = body;
        const candidate = candidates.find((c) => c.id === otherId);
        if (!candidate) return { error: "not_found" };
        entries.unshift({
          author,
          partner: otherId,
          item: {
            ...base,
            lane,
            nodeId,
            quote,
            topic,
            lead,
            history: [],
            second: "",
            proposal: "",
            objection: "",
            final: "",
            side: "lead",
            otherName: candidate.name,
            proposedBy: "",
          },
        });
      }
      key.remember();
    } else {
      const index = entries.findIndex((e) => e.item.id === body.id);
      const entry = entries[index];
      const item = entry && visible(entry);
      if (!entry || !item || item.revision !== body.revision) return { error: "conflict" };
      if (body.op === "revoke") {
        entries.splice(index, 1);
      } else if (
        (body.op === "share" && item.lane === "private") ||
        (body.op === "withdraw" && item.lane === "portfolio")
      ) {
        const lane = body.op === "share" ? "portfolio" : "private";
        const destination = context(state, account, params.documentId, lane);
        if (!destination?.student) return { error: "not_found" };
        if (destination.entries.length >= 100) return { error: "conflict" };
        const { id, revision, period, skill, text } = item;
        const copy = { id, revision: revision + 1, period, skill, text };
        entries.splice(index, 1);
        destination.entries.unshift({
          author: entry.author,
          item: lane === "portfolio" ? { ...copy, lane, feedback: "" } : { ...copy, lane },
        });
      } else if (body.op === "feedback" && item.lane === "portfolio") {
        entry.item = { ...item, revision: item.revision + 1, feedback: body.text };
      } else if (item.lane === "mentors" && !item.final) {
        if (body.op === "second" && item.side === "second" && !item.second) item.second = body.text;
        else if (body.op === "propose" && item.second && !item.proposal) {
          item.proposal = body.text;
          item.proposedBy = item.side;
        } else if (
          (body.op === "approve" || body.op === "return") &&
          item.proposal &&
          item.proposedBy !== item.side
        ) {
          if (body.op === "approve") item.final = item.proposal;
          else {
            const history = item.history ?? [];
            if (history.length >= 50 || !item.proposedBy) return { error: "conflict" };
            item.history = [
              ...history,
              {
                proposal: item.proposal,
                proposedBy: item.proposedBy,
                objection: body.text,
              },
            ];
            item.proposal = "";
            item.proposedBy = "";
            item.objection = body.text;
          }
        } else return { error: "conflict" };
        entry.item = { ...item, revision: item.revision + 1 };
      } else return { error: "conflict" };
    }
    return { status: 200, body: { saved: true } };
  },
};
