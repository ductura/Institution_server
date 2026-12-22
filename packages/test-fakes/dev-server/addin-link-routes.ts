// PROC-DODATAK-SRV: the add-in for Word and the extension for LibreOffice on the dev fake server
// (Ductus#2064, Ustav C-14, C-45). The student of an assignment (a student of its course) starts a
// link and gets a pairing code (8 characters, 10 minutes, once); the add-in pairs without a cookie
// and gets a token, then sends snapshots and pastes with `Authorization: Bearer`. Kept in memory as
// long as the fake runs; all values are invented.
import { randomBytes, randomInt, randomUUID } from "node:crypto";

import { PAIRING_CODE_ALPHABET, PAIRING_CODE_LENGTH } from "../../../server/contracts/index.ts";
import { requestKeyOf } from "./request-key.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";
import { studentAssignments } from "./student-routes.ts";

const CODE_MINUTES = 10;
const SNAPSHOT_GAP_MS = 10_000;
const SNAPSHOT_MAX_CODE_POINTS = 1_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/u;
const CODE = new RegExp(`^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`, "u");

type Source = "addin_word" | "addin_libreoffice";
type Record = {
  recordId: string;
  kind: "snapshot" | "paste";
  trigger: "interval" | "save" | null;
  characters: number;
  text: string | null;
  source: Source;
  receivedAt: string;
};
type Link = {
  linkId: string;
  assignmentId: string;
  studentId: string;
  code: string | null;
  token: string | null;
  source: Source | null;
  codeExpiresAt: Date;
  createdAt: Date;
  pairedAt: Date | null;
  revokedAt: Date | null;
  records: Record[];
};

const LINKS = new WeakMap<State, Link[]>();
const linksOf = (state: State): Link[] => {
  let links = LINKS.get(state);
  if (links === undefined) {
    links = [];
    LINKS.set(state, links);
  }
  return links;
};

const newCode = () =>
  Array.from(
    { length: PAIRING_CODE_LENGTH },
    () => PAIRING_CODE_ALPHABET[randomInt(PAIRING_CODE_ALPHABET.length)],
  ).join("");

/** For tests: a link of a work with a known code (pending) or a known token (paired). */
export function plantAddinLink(
  state: State,
  link: {
    assignmentId: string;
    studentId: string;
    code?: string;
    token?: string;
    recordId?: string;
  },
): void {
  const now = new Date();
  linksOf(state).push({
    linkId: randomUUID(),
    assignmentId: link.assignmentId,
    studentId: link.studentId,
    code: link.token === undefined ? (link.code ?? newCode()) : null,
    token: link.token ?? null,
    source: link.token === undefined ? null : "addin_word",
    codeExpiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000),
    createdAt: now,
    pairedAt: link.token === undefined ? null : now,
    revokedAt: null,
    records:
      link.recordId === undefined
        ? []
        : [
            {
              recordId: link.recordId,
              kind: "snapshot",
              trigger: "save",
              characters: 9,
              text: "Primjer",
              source: "addin_word",
              receivedAt: now.toISOString(),
            },
          ],
  });
}

const live = (state: State, assignmentId: string, studentId: string) =>
  linksOf(state).find(
    (l) => l.assignmentId === assignmentId && l.studentId === studentId && l.revokedAt === null,
  );

function linkBody(link: Link, now: Date) {
  const state =
    link.revokedAt !== null
      ? "revoked"
      : link.pairedAt !== null
        ? "paired"
        : link.codeExpiresAt.getTime() <= now.getTime()
          ? "expired"
          : "pending";
  return {
    linkId: link.linkId,
    state,
    source: link.source,
    codeExpiresAt: link.codeExpiresAt.toISOString(),
    createdAt: link.createdAt.toISOString(),
    pairedAt: link.pairedAt?.toISOString() ?? null,
    revokedAt: link.revokedAt?.toISOString() ?? null,
  } as const;
}

const summary = (link: Link, r: Record) => ({
  recordId: r.recordId,
  linkId: link.linkId,
  kind: r.kind,
  trigger: r.trigger,
  characters: r.characters,
  source: r.source,
  receivedAt: r.receivedAt,
});

/** The student of the assignment: a student of its course; else null (the same 404). */
function ownAssignmentId(
  state: State,
  account: Parameters<typeof studentAssignments>[1],
  id: string,
) {
  const lower = id.toLowerCase();
  return studentAssignments(state, account).some((a) => a.id === lower) ? lower : null;
}

const storable = (text: string): boolean => {
  if (/\p{Cs}/u.test(text) || text.includes("\u0000")) return false;
  let count = 0;
  for (const point of text) {
    count += point.length > 0 ? 1 : 0;
    if (count > SNAPSHOT_MAX_CODE_POINTS) return false;
  }
  return true;
};

export const ADDIN_LINK_HANDLERS: Handlers = {
  "student.addin-link.post": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = ownAssignmentId(state, account, params.assignmentId);
    if (assignmentId === null) return { error: "not_found" };
    const current = live(state, assignmentId, account.id);
    if (current?.pairedAt) return { error: "conflict" };
    const links = linksOf(state);
    if (current !== undefined) links.splice(links.indexOf(current), 1);
    const code = newCode();
    const link: Link = {
      linkId: randomUUID(),
      assignmentId,
      studentId: account.id,
      code,
      token: null,
      source: null,
      codeExpiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000),
      createdAt: now,
      pairedAt: null,
      revokedAt: null,
      records: current?.records ?? [],
    };
    links.push(link);
    return { status: 201, body: { code, link: linkBody(link, now) } };
  },
  "student.addin-link.get": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = ownAssignmentId(state, account, params.assignmentId);
    if (assignmentId === null) return { error: "not_found" };
    const current = live(state, assignmentId, account.id);
    const all = linksOf(state)
      .filter((l) => l.assignmentId === assignmentId && l.studentId === account.id)
      .flatMap((l) => l.records.map((r) => summary(l, r)))
      .sort((a, b) => (a.receivedAt < b.receivedAt ? 1 : a.receivedAt > b.receivedAt ? -1 : 0));
    return {
      status: 200,
      body: {
        link: current === undefined ? null : linkBody(current, now),
        records: all.slice(0, 500),
        recordCount: all.length,
      },
    };
  },
  "student.addin-link.delete": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = ownAssignmentId(state, account, params.assignmentId);
    if (assignmentId === null) return { error: "not_found" };
    const current = live(state, assignmentId, account.id);
    if (current === undefined) return { error: "not_found" };
    current.revokedAt = now;
    current.code = null;
    current.token = null;
    return { status: 200, body: { link: linkBody(current, now) } };
  },
  "student.addin-record.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = ownAssignmentId(state, account, params.assignmentId);
    const recordId = params.recordId.toLowerCase();
    if (assignmentId === null || !UUID.test(recordId)) return { error: "not_found" };
    for (const link of linksOf(state)) {
      if (link.assignmentId !== assignmentId || link.studentId !== account.id) continue;
      const found = link.records.find((r) => r.recordId === recordId);
      if (found !== undefined)
        return { status: 200, body: { ...summary(link, found), text: found.text } };
    }
    return { error: "not_found" };
  },
  "addin.pair.post": ({ state, body, now }) => {
    const code = body.code.replace(/[\s-]/gu, "").toUpperCase();
    const link = CODE.test(code) ? linksOf(state).find((l) => l.code === code) : undefined;
    if (link === undefined || link.revokedAt !== null || link.pairedAt !== null) {
      return { error: "not_found" };
    }
    if (link.codeExpiresAt.getTime() <= now.getTime()) return { error: "not_found" };
    const course = state.courses.find(
      (c) => c.id === state.assignments.find((a) => a.id === link.assignmentId)?.courseId,
    );
    if (course === undefined || !course.studentIds.includes(link.studentId)) {
      return { error: "not_found" };
    }
    link.token = randomBytes(32).toString("base64url");
    link.code = null;
    link.pairedAt = now;
    link.source = body.application === "word" ? "addin_word" : "addin_libreoffice";
    return {
      status: 200,
      body: {
        token: link.token,
        linkId: link.linkId,
        assignmentId: link.assignmentId,
        source: link.source,
      },
    };
  },
  "addin.records.post": ({ state, body, header, now }) => {
    const token = BEARER.exec(header("authorization") ?? "")?.[1];
    const link =
      token === undefined
        ? undefined
        : linksOf(state).find((l) => l.token === token && l.revokedAt === null);
    if (link === undefined || link.source === null) return { error: "unauthorized" };
    const course = state.courses.find(
      (c) => c.id === state.assignments.find((a) => a.id === link.assignmentId)?.courseId,
    );
    if (course === undefined || !course.studentIds.includes(link.studentId)) {
      return { error: "unauthorized" };
    }
    if (body.kind === "snapshot" && !storable(body.text)) return { error: "invalid_input" };
    // The key belongs to the link, as in the database: the add-in has no session.
    const key = requestKeyOf(state, link.linkId, "addin.records.post", body.requestKey, [
      body.kind,
      ...(body.kind === "snapshot" ? [body.trigger, body.text] : [body.characters]),
    ]);
    if (key.use === "other") return { error: "invalid_input" };
    if (key.use === "repeat") {
      const kept = link.records.find((r) => r.recordId === key.outcomeId);
      if (kept === undefined) return { error: "unauthorized" };
      return {
        status: 201,
        body: { recordId: kept.recordId, source: kept.source, receivedAt: kept.receivedAt },
      };
    }
    if (body.kind === "snapshot") {
      const last = link.records.findLast((r) => r.kind === "snapshot");
      if (last !== undefined && now.getTime() - Date.parse(last.receivedAt) < SNAPSHOT_GAP_MS) {
        return { error: "too_many_attempts" };
      }
    }
    const receivedAt = now.toISOString();
    const record: Record =
      body.kind === "snapshot"
        ? {
            recordId: randomUUID(),
            kind: "snapshot",
            trigger: body.trigger,
            characters: [...body.text].length,
            text: body.text,
            source: link.source,
            receivedAt,
          }
        : {
            recordId: randomUUID(),
            kind: "paste",
            trigger: null,
            characters: body.characters,
            text: null,
            source: link.source,
            receivedAt,
          };
    link.records.push(record);
    key.remember(record.recordId);
    return {
      status: 201,
      body: { recordId: record.recordId, source: record.source, receivedAt },
    };
  },
};
