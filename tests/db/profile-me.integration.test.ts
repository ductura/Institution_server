import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createWithActor, type WithActor } from "../../server/database/index.ts";
import {
  createDatabases,
  createLayers,
  createMeRouteFor,
  type Running,
  startServer,
} from "../../server/http/index.ts";
import { newSessionToken } from "../../server/session/index.ts";

// Real HTTP and production readers over separate PostgreSQL transactions.
// The transition runs after the account transaction commits and before the
// eligibility transaction begins, making the logout/expiry race deterministic.
// Every institution, person and token is invented and removed after the file.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_URL =
  process.env.APP_DATABASE_URL ??
  "postgres://ductus_app_local:ductus-app-local-only@127.0.0.1:54329/ductura";
const ORIGIN = "https://ductura.example.invalid";
const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const user = randomUUID();
const admin = new pg.Pool({ connectionString: ADMIN_URL });
const app = new pg.Pool({ connectionString: APP_URL });
const realWithActor = createWithActor(app);
const databases = createDatabases();
let server: Running | undefined;
let afterAccount: (() => Promise<void>) | undefined;
let attempts = 0;
let disconnect = false;

const withActor: WithActor = async (token, run) => {
  attempts += 1;
  const result = await realWithActor(token, async (tx) => {
    if (disconnect) {
      disconnect = false;
      await tx.query("SELECT pg_catalog.pg_terminate_backend(pg_catalog.pg_backend_pid())");
    }
    return run(tx);
  });
  const transition = afterAccount;
  afterAccount = undefined;
  await transition?.();
  return result;
};

async function open(): Promise<string> {
  const { token, tokenHash } = newSessionToken();
  await admin.query(
    `INSERT INTO identity.session
       (token_hash, user_id, institution_id, created_at, expires_at)
     VALUES ($1, $2, $3, now() - interval '3 hours', now() + interval '1 hour')`,
    [tokenHash, user, institution],
  );
  return token;
}

async function get(token: string) {
  const response = await fetch(`http://127.0.0.1:${server!.port}/api/v1/me`, {
    headers: { cookie: `__Host-ductus_session=${token}`, "sec-fetch-site": "same-origin" },
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-me-${suffix}`,
  ]);
  await admin.query(
    `INSERT INTO identity.user_account
       (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, 'https://issuer.example.invalid', $3, $4)`,
    [user, institution, `sub-${suffix}`, `profile-${suffix}@example.invalid`],
  );
  // ARH-B1b: the student role comes from an open course membership only.
  await admin.query(
    `WITH c AS (
       INSERT INTO institution.course (institution_id,name,academic_year,ai_policy,created_by)
       VALUES ($1,'Kolegij (test)','2026/2027','prohibited',$2) RETURNING id)
     INSERT INTO institution.course_member (course_id,institution_id,user_id,role)
     SELECT id,$1,$2,'student' FROM c`,
    [institution, user],
  );
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [createMeRouteFor({ withActor })],
  });
});

afterEach(async () => {
  afterAccount = undefined;
  attempts = 0;
  disconnect = false;
  vi.restoreAllMocks();
  await admin.query("DELETE FROM identity.session WHERE user_id = $1", [user]);
});

afterAll(async () => {
  await server?.close();
  await databases.close();
  await app.end();
  try {
    await admin.query("DELETE FROM identity.session WHERE user_id = $1", [user]);
    await admin.query("DELETE FROM institution.course_member WHERE institution_id = $1", [
      institution,
    ]);
    await admin.query("DELETE FROM institution.course WHERE institution_id = $1", [institution]);
    await admin.query("DELETE FROM identity.user_account WHERE id = $1", [user]);
    await admin.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
  } finally {
    await admin.end();
  }
});

describe("GET /api/v1/me across the two database reads", () => {
  it("returns the live account and eligibility", async () => {
    const response = await get(await open());
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      institution: { slug: `it-me-${suffix}` },
      roles: ["student"],
      operator: false,
      appAdmin: false,
      mentorshipEligible: false,
      sessionTag: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    // Account, eligibility, then the operator and app-admin standing reads.
    expect(attempts).toBe(4);
  });

  it("keeps a database connection lost during eligibility at 503", async () => {
    const token = await open();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    afterAccount = async () => {
      disconnect = true;
    };

    const response = await get(token);
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: "unavailable" });
    expect(response.body).not.toHaveProperty("sessionTag");
    expect(attempts).toBe(2);
    expect(logged).toHaveBeenCalledTimes(1);
    expect((await get(token)).status).toBe(200);
  });

  it.each(["logout", "absolute expiry", "idle expiry"] as const)(
    "returns 401 when %s happens after the account read",
    async (reason) => {
      const token = await open();
      expect((await get(token)).status).toBe(200);
      attempts = 0;
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      afterAccount = async () => {
        if (reason === "logout") {
          const closed = await realWithActor(token, (tx) =>
            tx.query<{ closed: boolean }>("SELECT identity.close_current_session() AS closed"),
          );
          expect(closed.rows[0]?.closed).toBe(true);
        } else {
          const expiry =
            reason === "absolute expiry"
              ? "expires_at = now() - interval '1 second'"
              : "last_seen_at = now() - interval '2 hours'";
          await admin.query(`UPDATE identity.session SET ${expiry} WHERE user_id = $1`, [user]);
        }
      };

      const response = await get(token);
      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({ code: "unauthorized" });
      for (const field of [
        "institution",
        "roles",
        "journalScope",
        "sessionTag",
        "mentorshipEligible",
        "operator",
        "appAdmin",
      ])
        expect(response.body).not.toHaveProperty(field);
      expect(attempts).toBe(2);
      expect(logged).not.toHaveBeenCalled();
      expect((await get(token)).status).toBe(401);
    },
  );
});
