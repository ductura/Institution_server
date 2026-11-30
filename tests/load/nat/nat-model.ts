// SRV-NAT-PROBA: N students behind one address against the real rate limiter,
// on a virtual clock. No network, no sockets. Addresses are documentation
// ranges only (RFC 5737); cookies and accounts are invented.
import type { IncomingMessage } from "node:http";

import {
  clientIpLayer,
  createRateLimiter,
  DEFAULT_RATE_LIMITS,
  type RateLimitClass,
  type RateLimiter,
  type RateLimits,
} from "../../../server/traffic/index.ts";

/** The three documentation ranges the task allows (RFC 5737). */
export const NAT_ADDRESS = "192.0.2.10";
export const OTHER_ADDRESS = "198.51.100.20";
export const THIRD_ADDRESS = "203.0.113.30";

const COOKIE = "__Host-nat_session";

function tokenOf(request: IncomingMessage): string | undefined {
  const header = request.headers.cookie;
  if (typeof header !== "string") return undefined;
  const at = header.indexOf(`${COOKIE}=`);
  return at < 0 ? undefined : header.slice(at + COOKIE.length + 1);
}

export type Outcome =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly bucket: string; readonly retryAfter: number };

export type Student = { readonly id: number; readonly cookie: string };

export const students = (count: number): Student[] =>
  Array.from({ length: count }, (_, i) => ({
    id: i,
    cookie: `${COOKIE}=nat-student-${String(i).padStart(5, "0")}`,
  }));

export const REQUESTS = {
  login: { method: "GET", url: "/api/v1/auth/login" },
  callback: { method: "GET", url: "/api/v1/auth/callback" },
  enroll: { method: "POST", url: "/api/v1/student/enrollments" },
  open: { method: "POST", url: "/api/v1/evidence/open" },
  save: { method: "POST", url: "/api/v1/evidence/commit" },
  submit: { method: "POST", url: "/api/v1/submission" },
} as const;
export type Step = keyof typeof REQUESTS;

export function createNatLab(limits: RateLimits = DEFAULT_RATE_LIMITS) {
  let current = 0;
  // A virtual clock: time moves only when the scenario says so.
  const clock = {
    nowMs: (): number => current,
    advance: (ms: number): void => {
      current += ms;
    },
  };
  const limiter: RateLimiter = createRateLimiter({
    limits,
    now: clock.nowMs,
    sessionTokenOf: tokenOf,
  });
  const layer = clientIpLayer([]);

  async function send(
    step: Step,
    student: Student | null,
    ip: string = NAT_ADDRESS,
  ): Promise<Outcome> {
    const headers: Record<string, string> = {};
    if (student !== null && step !== "login" && step !== "callback")
      headers.cookie = student.cookie;
    const request = {
      ...REQUESTS[step],
      headers,
      socket: { remoteAddress: ip },
    } as unknown as IncomingMessage;
    await layer(request);
    const decision = limiter.check(request);
    return decision.allowed
      ? { allowed: true }
      : { allowed: false, bucket: decision.bucket, retryAfter: decision.retryAfter };
  }

  return { clock, send };
}
export type NatLab = ReturnType<typeof createNatLab>;

export type Tally = {
  sent: number;
  allowed: number;
  refused: number;
  perAddress: number;
  perAccount: number;
  maxRetryAfter: number;
};
const empty = (): Tally => ({
  sent: 0,
  allowed: 0,
  refused: 0,
  perAddress: 0,
  perAccount: 0,
  maxRetryAfter: 0,
});

function add(tally: Tally, outcome: Outcome): void {
  tally.sent += 1;
  if (outcome.allowed) {
    tally.allowed += 1;
    return;
  }
  tally.refused += 1;
  if (outcome.bucket === "per_address") tally.perAddress += 1;
  else tally.perAccount += 1;
  tally.maxRetryAfter = Math.max(tally.maxRetryAfter, outcome.retryAfter);
}

/** One burst: every student sends the step once, at the current virtual time. */
export async function burst(
  lab: NatLab,
  step: Step,
  group: readonly Student[],
  perStudent = 1,
): Promise<Tally> {
  const tally = empty();
  for (const student of group) {
    for (let i = 0; i < perStudent; i += 1) add(tally, await lab.send(step, student));
  }
  return tally;
}

/** A login is two requests (login, callback) on one address bucket. */
export async function loginBurst(
  lab: NatLab,
  group: readonly Student[],
): Promise<{ admitted: number; refusedAt: Tally }> {
  const tally = empty();
  let admitted = 0;
  for (const student of group) {
    const first = await lab.send("login", student);
    add(tally, first);
    if (!first.allowed) continue;
    const second = await lab.send("callback", student);
    add(tally, second);
    if (second.allowed) admitted += 1;
  }
  return { admitted, refusedAt: tally };
}

/**
 * Simultaneous entry: every student's login request arrives before any OIDC
 * callback does (the worst ordering). Returns both phases separately.
 */
export async function loginPhased(
  lab: NatLab,
  group: readonly Student[],
): Promise<{ starts: Tally; callbacks: Tally }> {
  const starts = await burst(lab, "login", group);
  const callbacks = await burst(lab, "callback", group);
  return { starts, callbacks };
}

/**
 * Everyone logs in. A student who is refused waits the Retry-After and
 * continues from the step that was refused (the best case: a student who
 * starts over burns one more token). Returns virtual seconds until the last
 * is in. Once the address refuses, every later student would too, so the
 * whole queue waits.
 */
export async function loginUntilAllIn(lab: NatLab, group: readonly Student[]): Promise<number> {
  const start = lab.clock.nowMs();
  for (const student of group) {
    for (const step of ["login", "callback"] as const) {
      for (;;) {
        const outcome = await lab.send(step, student);
        if (outcome.allowed) break;
        lab.clock.advance(outcome.retryAfter * 1000);
      }
    }
  }
  return (lab.clock.nowMs() - start) / 1000;
}

export type SyncResult = { readonly bursts: readonly Tally[] };

/** Synchronised saves: all students save together, every `everySeconds`, `rounds` times. */
export async function syncRounds(
  lab: NatLab,
  group: readonly Student[],
  everySeconds: number,
  rounds: number,
): Promise<SyncResult> {
  const bursts: Tally[] = [];
  for (let round = 0; round < rounds; round += 1) {
    bursts.push(await burst(lab, "save", group));
    lab.clock.advance(everySeconds * 1000);
  }
  return { bursts };
}

export const CLASS_OF_STEP: Readonly<Record<Step, RateLimitClass>> = {
  login: "login",
  callback: "login",
  enroll: "enroll",
  open: "default",
  save: "save",
  submit: "default",
};
