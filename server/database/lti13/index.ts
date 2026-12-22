// LTI13-SRV: the database port of the LTI 1.3 tool (20261226260000). The first
// three steps of a launch run with no session at all (the platform posts, not a
// signed-in person): keep the attempt, take it once, record what the verified
// id token said. Everything after runs as the signed-in account (withActor):
// claim the launch, link the resource, answer Deep Linking, send a score, read
// the membership list. Only hashes of the state and the handle reach the
// database, never the values. Every refusal of a relation is one not_found
// (C-23); ZD401 is unauthenticated, ZD422 invalid, ZD409 conflict, anything
// else unavailable; a row of an unexpected shape is unavailable too.
import type { ActorTransaction, WithActor } from "../index.ts";
import { namesWithheld } from "../work-ref/index.ts";

type Failure = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "conflict" | "unavailable";
};

export type Lti13MessageKind = "resource_link" | "deep_linking";
export type Lti13Role = "teacher" | "student" | "other";

export type Lti13AttemptInput = {
  readonly stateSha256: Uint8Array;
  readonly nonce: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly targetLinkUri: string;
};
export type Lti13Attempt = {
  readonly nonce: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly targetLinkUri: string;
  /** Seconds since the epoch. */
  readonly expiresAt: number;
};
/** What the verified id token said; the keys are exactly these. */
export type Lti13LaunchClaims = {
  readonly messageType: Lti13MessageKind;
  readonly deploymentId: string;
  readonly platformUserId: string;
  /** The AAI@EduHr identity the token names; the claim needs the account's own. */
  readonly platformAaiId: string | null;
  readonly ltiRole: Lti13Role;
  readonly contextId: string | null;
  readonly contextTitle: string | null;
  readonly resourceLinkId: string | null;
  readonly deepLinkReturnUrl: string | null;
  readonly deepLinkData: string | null;
  readonly lineitemUrl: string | null;
  readonly membershipsUrl: string | null;
};
export type Lti13Claim = {
  readonly launchId: string;
  /** The registration of the launch, and the slug of the claimer's institution. */
  readonly issuer: string;
  readonly clientId: string;
  readonly institutionSlug: string;
  readonly messageType: Lti13MessageKind;
  readonly ltiRole: Lti13Role;
  readonly contextTitle: string | null;
  readonly assignmentId: string | null;
  readonly suggestedAssignmentId: string | null;
};
export type Lti13Link = {
  readonly assignmentId: string;
  readonly scores: boolean;
  readonly members: boolean;
};
export type Lti13DeepLinkTarget = {
  readonly issuer: string;
  readonly clientId: string;
  readonly deploymentId: string;
  readonly returnUrl: string;
  readonly data: string | null;
  readonly title: string;
};
export type Lti13ScoreTarget = {
  /** The pending audit event of this target, written before anything is sent. */
  readonly eventId: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly lineitemUrl: string;
  readonly platformUserId: string;
};
/** What a platform did with a score: took it, answered no, or gave no (timely) answer. */
export type Lti13ScoreOutcome = "sent" | "refused" | "unknown";
export type Lti13MembersTarget = {
  readonly issuer: string;
  readonly clientId: string;
  readonly membershipsUrl: string;
  readonly linked: readonly { readonly platformUserId: string; readonly studentId: string }[];
};

/** The request key and all it is compared with besides the assignment and the student. */
export type Lti13KeyedScore = {
  readonly requestKey: string;
  readonly scoreGiven: number;
  readonly scoreMaximum: number;
  readonly comment: string | null;
};

export type Lti13Store = {
  putAttempt(input: Lti13AttemptInput): Promise<{ readonly status: "ok" } | Failure>;
  takeAttempt(
    stateSha256: Uint8Array,
  ): Promise<{ readonly status: "ok"; readonly attempt: Lti13Attempt } | Failure>;
  recordLaunch(
    stateSha256: Uint8Array,
    handleSha256: Uint8Array,
    claims: Lti13LaunchClaims,
  ): Promise<{ readonly status: "ok" } | Failure>;
  /**
   * `accept` runs inside the transaction: false (the registration is not one
   * of the claimer's institution) rolls the claim back and answers not_found.
   */
  claim(
    token: string,
    handleSha256: Uint8Array,
    accept: (claim: Lti13Claim) => boolean,
  ): Promise<{ readonly status: "ok"; readonly claim: Lti13Claim } | Failure>;
  linkResource(
    token: string,
    launchId: string,
    assignmentId: string,
  ): Promise<{ readonly status: "ok"; readonly link: Lti13Link } | Failure>;
  deepLinkTarget(
    token: string,
    launchId: string,
    assignmentId: string,
    /** Builds the signed response inside the transaction; a throw rolls the use back. */
    answer: (target: Lti13DeepLinkTarget) => Promise<string>,
  ): Promise<
    { readonly status: "ok"; readonly target: Lti13DeepLinkTarget; readonly jwt: string } | Failure
  >;
  /**
   * Starts sending a score: the targets, each with its pending audit event,
   * committed before the caller sends anything (no transaction is held while
   * a platform answers). No target is not_linked, or not_found with a key.
   * With a key already used, `repeated`: how many platforms that sending had,
   * and whether every one is known to have taken the score. The caller then
   * sends nothing.
   */
  beginScore(
    token: string,
    assignmentId: string,
    studentId: string,
    keyed?: Lti13KeyedScore,
  ): Promise<
    | { readonly status: "ok"; readonly targets: readonly Lti13ScoreTarget[] }
    | { readonly status: "repeated"; readonly sent: number; readonly confirmed: boolean }
    | { readonly status: "not_linked" }
    | Failure
  >;
  /** Records one target's outcome, once, in its own transaction. */
  recordScoreOutcome(
    token: string,
    eventId: string,
    outcome: Lti13ScoreOutcome,
  ): Promise<{ readonly status: "ok" } | Failure>;
  membersTarget(
    token: string,
    assignmentId: string,
  ): Promise<{ readonly status: "ok"; readonly target: Lti13MembersTarget | null } | Failure>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KINDS: ReadonlySet<string> = new Set(["resource_link", "deep_linking"]);
const ROLES: ReadonlySet<string> = new Set(["teacher", "student", "other"]);

class Malformed extends Error {}
class Refused extends Error {}

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function failureOf(thrown: unknown): Failure {
  if (thrown instanceof Malformed) return { status: "unavailable" };
  if (thrown instanceof Refused) return { status: "not_found" };
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403" || code === "ZD404") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid" };
  if (code === "ZD409") return { status: "conflict" };
  return { status: "unavailable" };
}

/**
 * A score goes to the platform under the student's name. While the assignment's works go without
 * one it is not found; the transaction is rolled back, so no sending is recorded.
 */
async function requireNames(tx: ActorTransaction, assignmentId: string): Promise<void> {
  if (await namesWithheld(tx, assignmentId)) throw new Refused();
}

function uuid(value: unknown): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new Malformed();
  return value;
}

function text(value: unknown): string {
  if (typeof value !== "string" || value === "") throw new Malformed();
  return value;
}

function textOrNull(value: unknown): string | null {
  return value === null ? null : text(value);
}

function uuidOrNull(value: unknown): string | null {
  return value === null ? null : uuid(value);
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Malformed();
  return value as Record<string, unknown>;
}

function seconds(value: unknown): number {
  const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : null;
  if (date === null || Number.isNaN(date.getTime())) throw new Malformed();
  return Math.floor(date.getTime() / 1000);
}

async function one(
  tx: ActorTransaction,
  sql: string,
  values: readonly unknown[],
): Promise<Record<string, unknown>> {
  const rows = (await tx.query<Record<string, unknown>>(sql, [...values])).rows;
  if (rows.length !== 1 || rows[0] === undefined) throw new Malformed();
  return rows[0];
}

function claimOf(value: unknown): Lti13Claim {
  const row = object(value);
  if (typeof row.messageType !== "string" || !KINDS.has(row.messageType)) throw new Malformed();
  if (typeof row.ltiRole !== "string" || !ROLES.has(row.ltiRole)) throw new Malformed();
  return {
    launchId: uuid(row.launchId),
    issuer: text(row.issuer),
    clientId: text(row.clientId),
    institutionSlug: text(row.institutionSlug),
    messageType: row.messageType as Lti13MessageKind,
    ltiRole: row.ltiRole as Lti13Role,
    contextTitle: textOrNull(row.contextTitle),
    assignmentId: uuidOrNull(row.assignmentId),
    suggestedAssignmentId: uuidOrNull(row.suggestedAssignmentId),
  };
}

function linkOf(value: unknown): Lti13Link {
  const row = object(value);
  if (typeof row.scores !== "boolean" || typeof row.members !== "boolean") throw new Malformed();
  return { assignmentId: uuid(row.assignmentId), scores: row.scores, members: row.members };
}

function deepLinkOf(value: unknown): Lti13DeepLinkTarget {
  const row = object(value);
  return {
    issuer: text(row.issuer),
    clientId: text(row.clientId),
    deploymentId: text(row.deploymentId),
    returnUrl: text(row.returnUrl),
    data: textOrNull(row.data),
    title: text(row.title),
  };
}

function keyedScoreOf(value: unknown) {
  const { repeated, sent, confirmed, targets } = object(value);
  if (repeated === false) return { status: "ok" as const, targets: scoreTargetsOf(targets) };
  if (repeated !== true || typeof confirmed !== "boolean") throw new Malformed();
  if (typeof sent !== "number" || !Number.isInteger(sent) || sent < 1 || sent > 20) {
    throw new Malformed();
  }
  return { status: "repeated" as const, sent, confirmed };
}

function scoreTargetsOf(value: unknown): Lti13ScoreTarget[] {
  if (!Array.isArray(value) || value.length > 20) throw new Malformed();
  return value.map((item) => {
    const row = object(item);
    return {
      eventId: uuid(row.eventId),
      issuer: text(row.issuer),
      clientId: text(row.clientId),
      lineitemUrl: text(row.lineitemUrl),
      platformUserId: text(row.platformUserId),
    };
  });
}

function membersOf(value: unknown): Lti13MembersTarget | null {
  if (value === null) return null;
  const row = object(value);
  if (!Array.isArray(row.linked)) throw new Malformed();
  return {
    issuer: text(row.issuer),
    clientId: text(row.clientId),
    membershipsUrl: text(row.membershipsUrl),
    linked: row.linked.map((item) => {
      const link = object(item);
      return { platformUserId: text(link.platformUserId), studentId: uuid(link.studentId) };
    }),
  };
}

export function createLti13Store(withActor: WithActor): Lti13Store {
  async function run<T>(token: string | null, fn: (tx: ActorTransaction) => Promise<T>) {
    try {
      return await withActor(token, fn);
    } catch (thrown) {
      return failureOf(thrown);
    }
  }
  return {
    putAttempt: (input) =>
      run(null, async (tx) => {
        await one(tx, 'SELECT app.lti_attempt_put($1::bytea, $2, $3, $4, $5) AS "expiresAt"', [
          Buffer.from(input.stateSha256),
          input.nonce,
          input.issuer,
          input.clientId,
          input.targetLinkUri,
        ]);
        return { status: "ok" as const };
      }),
    takeAttempt: (stateSha256) =>
      run(null, async (tx) => {
        const rows = (
          await tx.query<Record<string, unknown>>(
            'SELECT nonce, issuer, client_id AS "clientId", target_link_uri AS "targetLinkUri", expires_at AS "expiresAt" FROM app.lti_attempt_take($1::bytea)',
            [Buffer.from(stateSha256)],
          )
        ).rows;
        if (rows.length === 0) return { status: "not_found" as const };
        const row = rows[0]!;
        if (rows.length !== 1) throw new Malformed();
        return {
          status: "ok" as const,
          attempt: {
            nonce: text(row.nonce),
            issuer: text(row.issuer),
            clientId: text(row.clientId),
            targetLinkUri: text(row.targetLinkUri),
            expiresAt: seconds(row.expiresAt),
          },
        };
      }),
    recordLaunch: (stateSha256, handleSha256, claims) =>
      run(null, async (tx) => {
        await one(tx, "SELECT app.lti_launch_record($1::bytea, $2::bytea, $3::jsonb) AS done", [
          Buffer.from(stateSha256),
          Buffer.from(handleSha256),
          JSON.stringify(claims),
        ]);
        return { status: "ok" as const };
      }),
    claim: (token, handleSha256, accept) =>
      run(token, async (tx) => {
        const row = await one(tx, 'SELECT app.lti_launch_claim($1::bytea) AS "claim"', [
          Buffer.from(handleSha256),
        ]);
        const claim = claimOf(row.claim);
        if (!accept(claim)) throw new Refused();
        return { status: "ok" as const, claim };
      }),
    linkResource: (token, launchId, assignmentId) =>
      run(token, async (tx) => {
        const row = await one(tx, 'SELECT app.lti_link_resource($1::uuid, $2::uuid) AS "link"', [
          launchId,
          assignmentId,
        ]);
        return { status: "ok" as const, link: linkOf(row.link) };
      }),
    deepLinkTarget: (token, launchId, assignmentId, answer) =>
      run(token, async (tx) => {
        const row = await one(
          tx,
          'SELECT app.lti_deep_link_target($1::uuid, $2::uuid) AS "target"',
          [launchId, assignmentId],
        );
        const target = deepLinkOf(row.target);
        return { status: "ok" as const, target, jwt: await answer(target) };
      }),
    beginScore: (token, assignmentId, studentId, keyed) =>
      run(token, async (tx) => {
        if (keyed !== undefined) {
          const row = await one(
            tx,
            'SELECT app.lti_score_begin_with_key($1::uuid, $2::uuid, $3::uuid, $4::integer, $5::integer, $6) AS "begun"',
            [
              assignmentId,
              studentId,
              keyed.requestKey,
              keyed.scoreGiven,
              keyed.scoreMaximum,
              keyed.comment,
            ],
          );
          await requireNames(tx, assignmentId);
          return keyedScoreOf(row.begun);
        }
        const row = await one(tx, 'SELECT app.lti_score_begin($1::uuid, $2::uuid) AS "targets"', [
          assignmentId,
          studentId,
        ]);
        await requireNames(tx, assignmentId);
        const targets = scoreTargetsOf(row.targets);
        if (targets.length === 0) return { status: "not_linked" as const };
        return { status: "ok" as const, targets };
      }),
    recordScoreOutcome: (token, eventId, outcome) =>
      run(token, async (tx) => {
        await one(tx, "SELECT app.lti_score_outcome($1::uuid, $2) AS done", [eventId, outcome]);
        return { status: "ok" as const };
      }),
    membersTarget: (token, assignmentId) =>
      run(token, async (tx) => {
        const row = await one(tx, 'SELECT app.lti_members_target($1::uuid) AS "target"', [
          assignmentId,
        ]);
        return { status: "ok" as const, target: membersOf(row.target) };
      }),
  };
}
