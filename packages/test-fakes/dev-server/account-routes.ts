// Platform, client context, sign-in and profile routes of the dev fake server.
// Sign-in goes only through the local role switch: login sends the browser
// there, the callback ends at "/" and no provider is ever called (D-09).
import { API_VERSION, MIN_CLIENT_VERSION } from "../../../server/contracts/index.ts";
import { clearedSessionCookie, type Handlers } from "./server.ts";
import { fakeJournalScope, fakeSessionTag, INSTITUTION } from "./state.ts";

/** Invented WebAuthn values (32 bytes as base64url): the fake never checks a ceremony. */
const CHALLENGE = Buffer.alloc(32, 7).toString("base64url");
const RP_ID = "localhost";

/** IDE-2FA-SRV: an invented TOTP secret and recovery codes; the fake checks no code. */
const TOTP_SECRET = "A".repeat(32);
const RECOVERY_CODES = [..."ABCDEFGHIJ"].map((letter) => `ABCD-EFGH-IJKL-MNO${letter}`);

/** SRV-ME-PINS: each account's pinned places, kept as long as the fake runs. */
const PINS = new WeakMap<object, { href: string; label: string }[]>();

/** SRV-STANJE: each account's presence, kept as long as the fake runs; none until set. */
const APPEARANCE = new WeakMap<object, { revision: number; data: string }>();
const PRESENCE = new WeakMap<object, "online" | "busy" | "away">();

/** POST-SRV-ODSUTNOST: each account's away period, kept as long as the fake runs. */
type Away = { startsAt: string; endsAt: string; note: string };
const AWAY = new WeakMap<object, Away>();
const DAY_MS = 24 * 60 * 60 * 1000;

/** The period while it has not ended, and whether it holds at `now`, as the database answers. */
function awayState(away: Away | undefined, now: Date) {
  if (away === undefined || Date.parse(away.endsAt) <= now.getTime()) {
    return { away: null, active: false };
  }
  return { away: { ...away }, active: Date.parse(away.startsAt) <= now.getTime() };
}

export const ACCOUNT_HANDLERS: Handlers = {
  "platform.health.get": () => ({
    status: 200,
    body: {
      status: "ok",
      state: "ok",
      apiVersion: API_VERSION,
      serverVersion: "0.0.0",
      minClientVersion: MIN_CLIENT_VERSION,
    },
  }),
  "platform.ready.get": () => ({
    status: 200,
    body: {
      status: "ready",
      capabilities: { database: "ok", storage: "ok", signing: "ok", queue: "ok" },
    },
  }),
  "platform.status.get": ({ now }) => ({
    status: 200,
    body: {
      checkedAt: now.toISOString(),
      components: { writing: "radi", submission: "radi", mentorView: "radi" },
      maintenanceWindows: [],
    },
  }),
  "client.context.post": () => ({ status: 204 }),
  "client.error.post": () => ({ status: 204 }),
  "csp.reports.post": () => ({ status: 204 }),
  "csp.report-uri.post": () => ({ status: 204 }),
  "downloads.manifest.get": () => ({ status: 200, body: { packages: [] } }),

  "auth.login.get": ({ query }) => {
    const back = typeof query?.returnTo === "string" ? query.returnTo : "/";
    return {
      status: 303,
      headers: {
        location: `/__lazni/uloga?povratak=${encodeURIComponent(back)}`,
        "set-cookie": [clearedSessionCookie()],
      },
    };
  },
  "auth.callback.get": () => ({
    status: 303,
    headers: { location: "/", "set-cookie": [clearedSessionCookie()] },
  }),
  "auth.logout.post": ({ state, token }) => {
    if (token !== null) state.sessions.delete(token);
    return { status: 303, headers: { location: "/", "set-cookie": [clearedSessionCookie()] } };
  },
  "auth.logout-all.post": ({ state, account }) => {
    for (const [token, id] of state.sessions) if (id === account?.id) state.sessions.delete(token);
    return { status: 303, headers: { location: "/", "set-cookie": [clearedSessionCookie()] } };
  },
  "auth.backchannel-logout.post": () => ({ status: 200 }),
  "auth.webauthn-challenge.post": ({ body, account }) => ({
    status: 200,
    body:
      body.purpose === "registration"
        ? {
            challenge: CHALLENGE,
            rpId: RP_ID,
            timeoutMs: 60_000,
            purpose: "registration",
            userHandle: Buffer.from((account?.id ?? "").replaceAll("-", ""), "hex").toString(
              "base64url",
            ),
          }
        : {
            challenge: CHALLENGE,
            rpId: RP_ID,
            timeoutMs: 60_000,
            purpose: "assertion",
            allowCredentials: [],
          },
  }),
  "auth.webauthn-registration.post": () => ({ status: 204 }),
  "auth.webauthn-assertion.post": () => ({ status: 204 }),
  "auth.second-factor.get": () => ({
    status: 200,
    body: {
      required: false,
      totp: "none",
      webauthn: false,
      confirmed: false,
      recoveryCodesLeft: 0,
      locked: false,
    },
  }),
  "auth.totp-enrolment.post": () => ({
    status: 200,
    body: {
      secret: TOTP_SECRET,
      otpauthUri: `otpauth://totp/Ductura?secret=${TOTP_SECRET}&issuer=Ductura`,
    },
  }),
  "auth.totp-enrolment-confirm.post": () => ({
    status: 200,
    body: { recoveryCodes: RECOVERY_CODES },
  }),
  "auth.totp-verify.post": () => ({ status: 204 }),
  "auth.totp-recovery.post": () => ({ status: 204 }),
  "auth.totp-recovery-codes.post": () => ({ status: 200, body: { recoveryCodes: RECOVERY_CODES } }),

  "profile.me.get": ({ account, token }) =>
    account === null || token === null
      ? { error: "unauthorized" }
      : {
          status: 200,
          body: {
            institution: { ...INSTITUTION },
            roles: [...account.roles],
            displayName: `${account.givenName} ${account.familyName}`,
            // SRV-PRAVILA-FAKULTETA: the invented institution is its own unit.
            unit: { ...INSTITUTION },
            journalScope: fakeJournalScope(account.id),
            sessionTag: fakeSessionTag(token),
            // SRV-MENTOR-PRAVO: every fake student is in a last undergraduate
            // year, so the request for a mentor stays open in the dev server.
            mentorshipEligible: account.roles.includes("student"),
          },
        },
  // SRV-1403: a fake teacher is affiliated by an unscoped hrEdu value; every
  // other account stays a student with the closed code.
  "profile.staff-affiliation.get": ({ account, now }) => {
    if (account === null) return { error: "unauthorized" };
    return account.roles.includes("teacher")
      ? {
          status: 200,
          body: {
            confirmed: true,
            source: "hrEduPersonAffiliation",
            confirmedAt: now.toISOString(),
          },
        }
      : { status: 200, body: { confirmed: false, code: "staff_affiliation_missing" } };
  },
  // SRV-DS-ISVU-SINK: the fake has no roster import, so every course it holds
  // counts as synced by ISVU now; an account in no course with no role but
  // student is unrecognised (it reads enrolment by code), any other is not.
  "profile.isvu-sync.get": ({ state, account, now }) => {
    if (account === null) return { error: "unauthorized" };
    const member = state.courses.some(
      (course) =>
        course.holderId === account.id ||
        course.studentIds.includes(account.id) ||
        course.groups.some(
          (group) => group.teacherIds.includes(account.id) || group.studentIds.includes(account.id),
        ),
    );
    return {
      status: 200,
      body: member
        ? { syncedAt: now.toISOString(), unrecognized: false }
        : { syncedAt: null, unrecognized: account.roles.every((role) => role === "student") },
    };
  },
  "profile.interface-locale.get": ({ account }) =>
    account === null
      ? { error: "unauthorized" }
      : { status: 200, body: { locale: account.locale } },
  "profile.interface-locale.post": ({ account, body }) => {
    if (account === null) return { error: "unauthorized" };
    account.locale = body.locale;
    return { status: 200, body: { locale: body.locale } };
  },
  "me.pins.get": ({ account }) =>
    account === null
      ? { error: "unauthorized" }
      : { status: 200, body: { pins: PINS.get(account) ?? [] } },
  "me.pins.put": ({ account, body }) => {
    if (account === null) return { error: "unauthorized" };
    // A copy: the kept list never shares objects with a request body.
    const pins = body.pins.map(({ href, label }) => ({ href, label }));
    PINS.set(account, pins);
    return { status: 200, body: { pins: pins.map((p) => ({ ...p })) } };
  },
  "profile.appearance.get": ({ account }) =>
    account === null
      ? { error: "unauthorized" }
      : { status: 200, body: APPEARANCE.get(account) ?? { revision: 0, data: "" } },
  "profile.appearance.put": ({ account, body }) => {
    if (account === null) return { error: "unauthorized" };
    try {
      const doc: unknown = JSON.parse(body.data);
      if (
        Buffer.byteLength(body.data) > 524288 ||
        !doc ||
        typeof doc !== "object" ||
        !("version" in doc) ||
        doc.version !== 1
      ) {
        return { error: "invalid_input" };
      }
    } catch {
      return { error: "invalid_input" };
    }
    if ((APPEARANCE.get(account)?.revision ?? 0) !== body.revision) return { error: "conflict" };
    const next = { revision: body.revision + 1, data: body.data };
    APPEARANCE.set(account, next);
    return { status: 200, body: next };
  },
  "profile.presence.get": ({ account }) =>
    account === null
      ? { error: "unauthorized" }
      : { status: 200, body: { status: PRESENCE.get(account) ?? null } },
  "profile.presence.put": ({ account, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (body.status === null) PRESENCE.delete(account);
    else PRESENCE.set(account, body.status);
    return { status: 200, body: { status: body.status } };
  },
  "profile.away.get": ({ account, now }) =>
    account === null
      ? { error: "unauthorized" }
      : { status: 200, body: awayState(AWAY.get(account), now) },
  "profile.away.put": ({ account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (body.away === null) {
      AWAY.delete(account);
      return { status: 200, body: awayState(undefined, now) };
    }
    const starts = Date.parse(body.away.startsAt);
    const ends = Date.parse(body.away.endsAt);
    // The database's bounds: an end after the start and in the future, at most 366 days.
    if (
      !(ends > starts) ||
      ends <= now.getTime() ||
      ends - starts > 366 * DAY_MS ||
      ends > now.getTime() + 366 * DAY_MS ||
      body.away.note.trim() === ""
    ) {
      return { error: "invalid_input" };
    }
    const away = { startsAt: body.away.startsAt, endsAt: body.away.endsAt, note: body.away.note };
    AWAY.set(account, away);
    return { status: 200, body: awayState(away, now) };
  },
};
