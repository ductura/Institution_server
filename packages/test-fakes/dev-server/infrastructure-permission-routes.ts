// SRV-DOPUSTENJE-INFRA in the dev fake: the permission "infrastructure". The
// fake has no operator list and no network engineer account, so an
// institution administrator stands in for the operator (as in ops-routes.ts)
// and is also the only kind of account a grant can name. Grants and the log
// live in memory. All values are invented.
import { randomUUID } from "node:crypto";

import type { Account } from "./state.ts";
import type { Handlers } from "./server.ts";

/** The one invented institution of the fake (as in ops-routes.ts). */
const FAKE_INSTITUTION = "00000000-0000-4000-8000-5e5500000001";
const PERMISSION = "infrastructure" as const;

const isEligible = (account: Account): boolean => account.roles.includes("institution_admin");
const isOperator = isEligible;

export const INFRASTRUCTURE_PERMISSION_HANDLERS: Handlers = {
  "ops.infrastructure-permissions.get": ({ state, account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const grants = [...state.infrastructureGrants].map(([userId, grant]) => ({
      ...grant,
      userId,
      institutionId: FAKE_INSTITUTION,
      inForce: state.accounts.some((candidate) => candidate.id === userId && isEligible(candidate)),
    }));
    const events = [...state.infrastructureEvents].reverse().map((event) => ({ ...event }));
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { permission: PERMISSION, grants, events, truncated: false },
    };
  },
  "ops.infrastructure-permissions.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    const target = state.accounts.find((candidate) => candidate.id === body.userId);
    if (target === undefined) return { error: "not_found" };
    if (!isEligible(target) || target.id === account.id) return { error: "conflict" };
    const held = state.infrastructureGrants.get(target.id);
    if (held !== undefined) {
      return {
        status: 200,
        headers: { "cache-control": "no-store" },
        body: {
          permission: PERMISSION,
          ...held,
          userId: target.id,
          institutionId: FAKE_INSTITUTION,
          changed: false,
        },
      };
    }
    const grant = { permissionId: randomUUID(), grantedAt: now.toISOString() };
    state.infrastructureGrants.set(target.id, grant);
    state.infrastructureEvents.push({
      eventId: randomUUID(),
      action: "granted",
      permissionId: grant.permissionId,
      userId: target.id,
      institutionId: FAKE_INSTITUTION,
      operatorId: account.id,
      at: grant.grantedAt,
    });
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        permission: PERMISSION,
        ...grant,
        userId: target.id,
        institutionId: FAKE_INSTITUTION,
        changed: true,
      },
    };
  },
  "ops.infrastructure-revocations.post": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthenticated" };
    if (!isOperator(account)) return { error: "forbidden" };
    const target = state.accounts.find((candidate) => candidate.id === body.userId);
    if (target === undefined) return { error: "not_found" };
    const held = state.infrastructureGrants.get(target.id);
    const revokedAt = held === undefined ? null : now.toISOString();
    if (held !== undefined && revokedAt !== null) {
      state.infrastructureGrants.delete(target.id);
      state.infrastructureEvents.push({
        eventId: randomUUID(),
        action: "revoked",
        permissionId: held.permissionId,
        userId: target.id,
        institutionId: FAKE_INSTITUTION,
        operatorId: account.id,
        at: revokedAt,
      });
    }
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        permission: PERMISSION,
        permissionId: held?.permissionId ?? null,
        userId: target.id,
        institutionId: FAKE_INSTITUTION,
        revokedAt,
        changed: held !== undefined,
      },
    };
  },
  "infrastructure.permission.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    const grant = state.infrastructureGrants.get(account.id);
    if (grant === undefined || !isEligible(account)) return { error: "forbidden" };
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { permission: PERMISSION, grantedAt: grant.grantedAt },
    };
  },
};
