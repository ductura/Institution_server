// NF-O-USTANOVE-SRV in the dev fake: the operator brings an institution in
// (ops.institutions.get and .post, ops.institution-administrators.post,
// ops.institution-branding.put) and the institution's administrator reads the
// log of the own institution (institution.onboarding.get). As in
// infrastructure-permission-routes.ts the fake has no operator list, so an
// administrator or the operator account stands in for the operator. The
// institutions, their log and their marks live in memory, per fake state; the
// own institution of the fake is the one whose slug is INSTITUTION.slug. The
// real checks (second factor, issuer, the PNG or WebP header) are server/ and
// migration 20261223050000; the fake checks the signature and the size only.
// All values are invented.
import { createHash, randomUUID } from "node:crypto";

import { INSTITUTION, isOperatorAccount, type Account, type State } from "./state.ts";
import type { Handlers } from "./server.ts";

type Institution = {
  slug: string;
  displayName: string;
  aaiHomeOrg: string;
  studentSeats: number;
  teacherSeats: number;
  networkEngineerSeats: number;
  institutionAdminSeats: number;
  createdAt: string;
  administratorId: string | null;
  branded: boolean;
};
type Event = {
  eventId: string;
  action: "created" | "admin_appointed" | "branding_set";
  slug: string;
  operatorId: string;
  requestRef: string;
  userId: string | null;
  at: string;
};
type Mark = {
  shortLabel: string;
  universityNameHr: string | null;
  universityNameEn: string | null;
  sourceUrl: string | null;
  permissionNote: string | null;
  logo: { mediaType: "image/png" | "image/webp"; bytes: number; sha256: string } | null;
  updatedAt: string;
};
type Book = { institutions: Map<string, Institution>; events: Event[]; marks: Map<string, Mark> };

const books = new WeakMap<State, Book>();
function bookOf(state: State): Book {
  let book = books.get(state);
  if (book === undefined) {
    book = { institutions: new Map(), events: [], marks: new Map() };
    books.set(state, book);
  }
  return book;
}

const isOperator = isOperatorAccount;
const isAdmin = (account: Account): boolean => account.roles.includes("institution_admin");
const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const signed = (type: string, bytes: Buffer): boolean =>
  type === "image/png"
    ? bytes.subarray(0, 8).equals(PNG)
    : bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
const NO_STORE = { "cache-control": "no-store" } as const;
const SAME = [
  "displayName",
  "aaiHomeOrg",
  "studentSeats",
  "teacherSeats",
  "networkEngineerSeats",
  "institutionAdminSeats",
] as const;

const view = (institution: Institution) => ({
  slug: institution.slug,
  displayName: institution.displayName,
  aaiHomeOrg: institution.aaiHomeOrg,
  studentSeats: institution.studentSeats,
  teacherSeats: institution.teacherSeats,
  networkEngineerSeats: institution.networkEngineerSeats,
  institutionAdminSeats: institution.institutionAdminSeats,
  administrators: institution.administratorId === null ? 0 : 1,
  branded: institution.branded,
  createdAt: institution.createdAt,
});

export const INSTITUTION_ONBOARDING_HANDLERS: Handlers = {
  "ops.institutions.get": ({ state, account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const book = bookOf(state);
    return {
      status: 200,
      headers: NO_STORE,
      body: {
        institutions: [...book.institutions.values()].map(view),
        events: [...book.events].reverse().map((event) => ({ ...event })),
        truncated: false,
      },
    };
  },
  "ops.institutions.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    const book = bookOf(state);
    const held = book.institutions.get(body.slug);
    if (held !== undefined) {
      if (!SAME.every((key) => held[key] === body[key])) return { error: "conflict" };
      return {
        status: 200,
        headers: NO_STORE,
        body: { slug: held.slug, created: false, createdAt: held.createdAt },
      };
    }
    for (const other of book.institutions.values()) {
      if (other.aaiHomeOrg === body.aaiHomeOrg) return { error: "conflict" };
    }
    const createdAt = new Date(now).toISOString();
    book.institutions.set(body.slug, {
      slug: body.slug,
      displayName: body.displayName,
      aaiHomeOrg: body.aaiHomeOrg,
      studentSeats: body.studentSeats,
      teacherSeats: body.teacherSeats,
      networkEngineerSeats: body.networkEngineerSeats,
      institutionAdminSeats: body.institutionAdminSeats,
      createdAt,
      administratorId: null,
      branded: false,
    });
    book.events.push({
      eventId: randomUUID(),
      action: "created",
      slug: body.slug,
      operatorId: account.id,
      requestRef: body.requestRef,
      userId: null,
      at: createdAt,
    });
    return { status: 200, headers: NO_STORE, body: { slug: body.slug, created: true, createdAt } };
  },
  "ops.institution-administrators.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    const book = bookOf(state);
    const institution = book.institutions.get(params.slug);
    // The fake names an account as "<account key>@<aaiHomeOrg>".
    const target = state.accounts.find(
      (candidate) =>
        institution !== undefined &&
        body.hrEduPersonUniqueId === `${candidate.key}@${institution.aaiHomeOrg}`,
    );
    if (institution === undefined || target === undefined) return { error: "not_found" };
    if (institution.administratorId === target.id) {
      return {
        status: 200,
        headers: NO_STORE,
        body: { slug: institution.slug, userId: target.id, appointed: false, appointedAt: null },
      };
    }
    if (institution.administratorId !== null) return { error: "conflict" };
    const appointedAt = new Date(now).toISOString();
    institution.administratorId = target.id;
    book.events.push({
      eventId: randomUUID(),
      action: "admin_appointed",
      slug: institution.slug,
      operatorId: account.id,
      requestRef: body.requestRef,
      userId: target.id,
      at: appointedAt,
    });
    return {
      status: 200,
      headers: NO_STORE,
      body: { slug: institution.slug, userId: target.id, appointed: true, appointedAt },
    };
  },
  "ops.institution-branding.put": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    const book = bookOf(state);
    const institution = book.institutions.get(params.slug);
    if (institution === undefined) return { error: "not_found" };
    if ((body.logoMediaType === null) !== (body.logoBase64 === null)) {
      return { error: "invalid_input" };
    }
    let logo: Mark["logo"] = null;
    if (body.logoMediaType !== null && body.logoBase64 !== null) {
      const bytes = Buffer.from(body.logoBase64, "base64");
      if (bytes.length > 262_144 || !signed(body.logoMediaType, bytes)) {
        return { error: "invalid_input" };
      }
      logo = {
        mediaType: body.logoMediaType,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    }
    const at = new Date(now).toISOString();
    const mark: Mark = {
      shortLabel: body.shortLabel,
      universityNameHr: body.universityNameHr,
      universityNameEn: body.universityNameEn,
      sourceUrl: body.sourceUrl,
      permissionNote: body.permissionNote,
      logo,
      updatedAt: at,
    };
    book.marks.set(institution.slug, mark);
    institution.branded = true;
    book.events.push({
      eventId: randomUUID(),
      action: "branding_set",
      slug: institution.slug,
      operatorId: account.id,
      requestRef: body.requestRef,
      userId: null,
      at,
    });
    const { logo: stored, ...texts } = mark;
    return {
      status: 200,
      headers: NO_STORE,
      body: {
        ...texts,
        logo:
          stored === null
            ? null
            : {
                url: `/api/v1/institution/branding/logo/${stored.sha256}`,
                mediaType: stored.mediaType,
                width: 1,
                height: 1,
                sha256: stored.sha256,
                bytes: stored.bytes,
              },
      },
    };
  },
  "institution.onboarding.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!isAdmin(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const events = [...bookOf(state).events]
      .filter((event) => event.slug === INSTITUTION.slug)
      .reverse()
      .map(({ eventId, action, requestRef, userId, at }) => ({
        eventId,
        action,
        requestRef,
        userId,
        at,
      }));
    return { status: 200, headers: NO_STORE, body: { events, truncated: false } };
  },
};
