// The exam term proposals on the dev fake server (SRV-ROK-PRIJEDLOZI):
// institution.faculty-exam-term-proposals.get, .post, .confirm.post and
// .reject.post. Only the administrator uses them. A proposal is never a term:
// confirming it enters a v2 term through the exam term fake, so the term shows in
// institution.faculty-exam-terms.second.get. The server never fetches a source.
import { FACULTY_EXAM_TERM_HANDLERS } from "./faculty-exam-term-routes.ts";
import type { Handlers } from "./server.ts";
import type { Account, State } from "./state.ts";

type Parent = { name: string; startsOn: string };
type Status = "pending" | "confirmed" | "rejected" | "superseded";
type Proposal = {
  proposalId: string;
  name: string;
  startsOn: string;
  endsOn: string;
  kind: "regular" | "preterm" | "extraordinary";
  granularity: "period" | "written_window";
  parent: Parent | null;
  scopeNote: string | null;
  sourceUrl: string;
  sourceSha256: string;
  fetchedAt: string;
  tool: string;
  loadedAt: string;
  status: Status;
  termId: string | null;
};
type Loaded = {
  facultyKey: string;
  tool: string;
  faculties: { key: string }[];
  terms: {
    faculty: string;
    id: string;
    name: string;
    startsOn: string;
    endsOn: string;
    kind: Proposal["kind"];
    granularity: Proposal["granularity"];
    parentId?: string;
    sourceUrl: string;
    scopeNote?: string;
  }[];
  sources: { url: string; sha256: string; fetchedAt: string }[];
};

// The most pending proposals of one institution and terms of one load (contract).
const PENDING_MAX = 1000;
const LOAD_MAX = 200;
const kept = new WeakMap<State, Proposal[]>();
// Ids count up per fake state, so a scenario can name the first proposal.
const issued = new WeakMap<State, number>();
const nextId = (state: State): string => {
  const n = (issued.get(state) ?? 0) + 1;
  issued.set(state, n);
  return `00000000-0000-4000-9000-${n.toString(16).padStart(12, "0")}`;
};
const isAdmin = (account: Account | null): boolean =>
  account?.roles.includes("institution_admin") ?? false;
const dayExists = (day: string): boolean => {
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
};
// A name or note as the real adapter's isExamTermProposalInput takes it
// (isExamTermName and isExamTermNote of server/database/faculty-exam-terms):
// no space at either end, NFC, no lone surrogate, 1 to `limit` code points and
// none of the refused control or direction characters.
const NAME_LIMIT = 120;
const NOTE_LIMIT = 500;
const isRefused = (point: number): boolean =>
  point <= 0x1f ||
  (point >= 0x7f && point <= 0x9f) ||
  (point >= 0x202a && point <= 0x202e) ||
  (point >= 0x2066 && point <= 0x2069);
const validText = (text: string, limit: number): boolean => {
  if (text.trim() !== text || /[\uD800-\uDFFF]/u.test(text) || text.normalize("NFC") !== text) {
    return false;
  }
  const points = [...text];
  return (
    points.length >= 1 &&
    points.length <= limit &&
    points.every((point) => !isRefused(point.codePointAt(0)!))
  );
};
const order = (a: Proposal, b: Proposal): number =>
  a.startsOn.localeCompare(b.startsOn) ||
  Number(a.granularity === "written_window") - Number(b.granularity === "written_window") ||
  a.name.localeCompare(b.name) ||
  a.proposalId.localeCompare(b.proposalId);

type Content = Omit<
  Proposal,
  "proposalId" | "fetchedAt" | "tool" | "loadedAt" | "status" | "termId"
>;
const sameContent = (a: Content, b: Content): boolean =>
  a.endsOn === b.endsOn &&
  a.kind === b.kind &&
  a.granularity === b.granularity &&
  a.parent?.name === b.parent?.name &&
  a.parent?.startsOn === b.parent?.startsOn &&
  a.scopeNote === b.scopeNote &&
  a.sourceUrl === b.sourceUrl &&
  a.sourceSha256 === b.sourceSha256;

/** Read the standing v2 terms through the exam term fake; the one place the state is shared. */
const standing = (ctx: { state: State; account: Account | null; now: Date }) => {
  const second = FACULTY_EXAM_TERM_HANDLERS["institution.faculty-exam-terms.second.get"] as (
    c: unknown,
  ) => {
    body?: {
      terms: {
        termId: string;
        name: string;
        startsOn: string;
        parentTermId: string | null;
        endsOn: string | null;
        kind: string | null;
        granularity: string;
      }[];
    };
  };
  return second({ ...ctx, query: {}, params: {}, body: undefined }).body?.terms ?? [];
};

export const FACULTY_EXAM_TERM_PROPOSAL_HANDLERS: Handlers = {
  "institution.faculty-exam-term-proposals.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const proposals = (kept.get(state) ?? [])
      .filter((p) => p.status === "pending")
      .sort(order)
      .map(({ status: _status, termId: _termId, ...shown }) => shown);
    return { status: 200, body: { proposals } };
  },
  "institution.faculty-exam-term-proposals.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const doc = body as unknown as Loaded;
    if (!doc.faculties.some((f) => f.key === doc.facultyKey)) return { error: "invalid_input" };
    const own = doc.terms.filter((t) => t.faculty === doc.facultyKey);
    if (own.length < 1 || own.length > LOAD_MAX) return { error: "invalid_input" };
    if (new Set(doc.terms.map((t) => `${t.faculty}/${t.id}`)).size !== doc.terms.length) {
      return { error: "invalid_input" };
    }
    if (new Set(own.map((t) => `${t.startsOn}/${t.name}`)).size !== own.length) {
      return { error: "invalid_input" };
    }
    const wanted: (Content & { fetchedAt: string })[] = [];
    for (const t of own) {
      const source = doc.sources.find((s) => s.url === t.sourceUrl);
      if (source === undefined || source.fetchedAt > now.toISOString()) {
        return { error: "invalid_input" };
      }
      if (!dayExists(t.startsOn) || !dayExists(t.endsOn) || t.endsOn < t.startsOn) {
        return { error: "invalid_input" };
      }
      if (
        !validText(t.name, NAME_LIMIT) ||
        (t.scopeNote !== undefined && !validText(t.scopeNote, NOTE_LIMIT))
      ) {
        return { error: "invalid_input" };
      }
      let parent: Parent | null = null;
      if ((t.granularity === "written_window") !== (t.parentId !== undefined)) {
        return { error: "invalid_input" };
      }
      if (t.parentId !== undefined) {
        const period = own.find((p) => p.id === t.parentId);
        if (
          period === undefined ||
          period.granularity !== "period" ||
          t.startsOn < period.startsOn ||
          t.endsOn > period.endsOn
        ) {
          return { error: "invalid_input" };
        }
        parent = { name: period.name, startsOn: period.startsOn };
      }
      wanted.push({
        name: t.name,
        startsOn: t.startsOn,
        endsOn: t.endsOn,
        kind: t.kind,
        granularity: t.granularity,
        parent,
        scopeNote: t.scopeNote ?? null,
        sourceUrl: t.sourceUrl,
        sourceSha256: source.sha256,
        fetchedAt: source.fetchedAt,
      });
    }
    // All or nothing: work on a copy and store it once the whole load is valid.
    const all = (kept.get(state) ?? []).map((p) => ({ ...p }));
    let added = 0;
    let unchanged = 0;
    let superseded = 0;
    for (const w of wanted) {
      const day = all.filter((p) => p.startsOn === w.startsOn && p.name === w.name);
      const latest = day.filter((p) => p.status !== "superseded").at(-1);
      if (latest !== undefined && sameContent(latest, w)) {
        unchanged += 1;
        continue;
      }
      for (const p of day) {
        if (p.status === "pending") {
          p.status = "superseded";
          superseded += 1;
        }
      }
      all.push({
        ...w,
        proposalId: "",
        tool: doc.tool,
        loadedAt: now.toISOString(),
        status: "pending",
        termId: null,
      });
      added += 1;
    }
    if (all.filter((p) => p.status === "pending").length > PENDING_MAX) {
      return { error: "conflict" };
    }
    for (const p of all) if (p.proposalId === "") p.proposalId = nextId(state);
    kept.set(state, all);
    return { status: 200, body: { added, unchanged, superseded } };
  },
  "institution.faculty-exam-term-proposals.confirm.post": (ctx) => {
    const { state, account, params } = ctx;
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const found = (kept.get(state) ?? []).find((p) => p.proposalId === params.proposalId);
    if (found === undefined) return { error: "not_found" };
    if (found.status === "confirmed") return { status: 200, body: { termId: found.termId! } };
    if (found.status !== "pending") return { error: "conflict" };
    let parentTermId: string | null = null;
    if (found.parent !== null) {
      const { name, startsOn } = found.parent;
      const period = standing(ctx).find(
        (t) =>
          t.name === name &&
          t.startsOn === startsOn &&
          t.parentTermId === null &&
          t.endsOn !== null &&
          t.startsOn <= found.startsOn &&
          t.endsOn >= found.endsOn,
      );
      if (period === undefined) return { error: "conflict" };
      parentTermId = period.termId;
    }
    // A standing term of the day and name is the same term when its end, kind,
    // granularity and period match (its source and note stay); any other is a conflict.
    const same = standing(ctx).find((t) => t.name === found.name && t.startsOn === found.startsOn);
    if (same !== undefined) {
      const equal =
        same.endsOn === found.endsOn &&
        same.kind === found.kind &&
        same.granularity === found.granularity &&
        same.parentTermId === parentTermId;
      if (!equal) return { error: "conflict" };
      found.status = "confirmed";
      found.termId = same.termId;
      return { status: 200, body: { termId: same.termId } };
    }
    const enter = FACULTY_EXAM_TERM_HANDLERS["institution.faculty-exam-terms.second.post"] as (
      c: unknown,
    ) => { status?: number; body?: { termId: string }; error?: string };
    const reply = enter({
      ...ctx,
      query: {},
      params: {},
      body: {
        name: found.name,
        startsOn: found.startsOn,
        endsOn: found.endsOn,
        kind: found.kind,
        granularity: found.granularity,
        parentTermId,
        scopeNote: found.scopeNote,
        sourceUrl: found.sourceUrl,
      },
    });
    if (reply.body === undefined) return { error: "conflict" };
    found.status = "confirmed";
    found.termId = reply.body.termId;
    return { status: 200, body: { termId: reply.body.termId } };
  },
  "institution.faculty-exam-term-proposals.reject.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    const found = (kept.get(state) ?? []).find((p) => p.proposalId === params.proposalId);
    if (found === undefined) return { error: "not_found" };
    if (found.status === "pending") found.status = "rejected";
    return found.status === "rejected" ? { status: 204 } : { error: "conflict" };
  },
};
