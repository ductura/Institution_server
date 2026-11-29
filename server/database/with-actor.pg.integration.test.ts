// SRV-WITHACTOR-PUTOVANJA (NAC-F3-1000 3): withActor on PostgreSQL in fewer
// round trips, with the same guarantees. Every round trip is one call of the
// connection's query, which waits for the database to be ready again, so the
// calls are counted. The actor must never stay on the pooled connection:
// after a commit, a failure in fn, a failed COMMIT, a refused exit check or a
// dropped connection. Every identifier, token and password is random and
// synthetic. The broader withActor cases on PostgreSQL are in
// tests/db/with-actor.integration.test.ts.
import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "./with-actor.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const suffix = randomBytes(4).toString("hex");
// The login and schema exist only while this file runs.
const LOGIN = `it_with_actor_trips_${suffix}`;
const SCHEMA = `it_with_actor_trips_${suffix}`;
const password = randomBytes(24).toString("hex");
const newToken = () => randomBytes(32).toString("base64url");

const institution = randomUUID();
const userA = randomUUID();
const userB = randomUUID();
const tokenA = newToken();
const tokenB = newToken();

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const pools: pg.Pool[] = [];

/** A pool of the test login whose withActor counts its round trips. */
function counted(max = 1) {
  const url = new URL(ADMIN_URL);
  url.username = LOGIN;
  url.password = password;
  const pool = new pg.Pool({ connectionString: url.href, max });
  pools.push(pool);
  const trips = { count: 0 };
  const wrapped = new WeakSet<pg.PoolClient>();
  const withActor = createWithActor({
    connect: async () => {
      const client = await pool.connect();
      if (!wrapped.has(client)) {
        wrapped.add(client);
        const query = client.query.bind(client) as (...args: unknown[]) => unknown;
        Object.assign(client, {
          query: (...args: unknown[]) => {
            trips.count += 1;
            return query(...args);
          },
        });
      }
      return client;
    },
  } as unknown as pg.Pool);
  return { pool, trips, withActor };
}

const WHO =
  "SELECT app.current_user_id() AS user_id, pg_catalog.pg_backend_pid() AS pid, current_setting('app.session_token_hash', true) AS key";
type Who = { user_id: string | null; pid: number; key: string | null };
// What the pooled connection holds once withActor has given it back.
const LEFT = `SELECT pg_catalog.pg_backend_pid() AS pid, app.current_user_id() AS user_id,
  coalesce(current_setting('app.session_token_hash', true), '') AS key,
  coalesce(current_setting('app.session_token', true), '') AS token,
  coalesce(current_setting('app.with_actor_tx', true), '') AS marker,
  coalesce(current_setting('app.leftover', true), '') AS leftover`;
type Left = { pid: number; user_id: string | null; key: string; token: string; marker: string };

async function left(pool: pg.Pool): Promise<Left> {
  return (await pool.query<Left>(LEFT)).rows[0]!;
}

const rows = async (name: string) =>
  (
    await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ${SCHEMA}.note WHERE name = $1`,
      [name],
    )
  ).rows[0]!.n;

beforeAll(async () => {
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [LOGIN, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  // A table the login may write, with a unique key checked only at COMMIT.
  await admin.query(`CREATE SCHEMA ${SCHEMA}`);
  await admin.query(
    `CREATE TABLE ${SCHEMA}.note (name text NOT NULL, CONSTRAINT note_name_key UNIQUE (name) DEFERRABLE INITIALLY DEFERRED)`,
  );
  await admin.query(`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${LOGIN}`);
  await admin.query(`GRANT SELECT, INSERT ON ${SCHEMA}.note TO ${LOGIN}`);

  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-trips-${suffix}`,
  ]);
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $3, $4, 'sub-a', 'a@it-trips.invalid'), ($2, $3, $4, 'sub-b', 'b@it-trips.invalid')`,
    [userA, userB, institution, `https://issuer-${suffix}.invalid`],
  );
  for (const [token, user] of [
    [tokenA, userA],
    [tokenB, userB],
  ]) {
    await admin.query(
      `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
       VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
      [token, user, institution],
    );
  }
});

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await admin.query("DELETE FROM identity.session WHERE user_id = ANY ($1)", [[userA, userB]]);
  await admin.query("DELETE FROM identity.user_account WHERE id = ANY ($1)", [[userA, userB]]);
  await admin.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
  await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await admin.query(`DROP ROLE IF EXISTS ${LOGIN}`);
  await admin.end();
});

describe("withActor round trips on PostgreSQL", () => {
  it.each([
    ["a student's assignment list (one statement)", 1, 3],
    ["opening the evidence (six statements)", 6, 8],
  ])("takes %s in fn's own round trips plus two", async (_name, statements, expected) => {
    const { pool, trips, withActor } = counted();
    const seen = await withActor(tokenA, async (tx) => {
      const users: (string | null)[] = [];
      for (let i = 0; i < statements; i += 1) {
        users.push((await tx.query<Who>(WHO)).rows[0]!.user_id);
      }
      return users;
    });
    // RLS sees the real actor in every statement.
    expect(seen).toEqual(Array.from({ length: statements }, () => userA));
    expect(trips.count).toBe(expected);
    expect(await left(pool)).toMatchObject({ user_id: null, key: "", token: "", marker: "" });
  });

  it("takes two round trips when fn fails", async () => {
    const { trips, withActor } = counted();
    await expect(
      withActor(tokenA, async () => {
        throw new Error("fn failed");
      }),
    ).rejects.toThrow("fn failed");
    expect(trips.count).toBe(2);
  });
});

describe("withActor leaves no actor on the pooled connection", () => {
  it("after a commit, and the next call sees only its own actor", async () => {
    const { pool, withActor } = counted();
    const first = await withActor(tokenA, async (tx) => (await tx.query<Who>(WHO)).rows[0]!);
    expect(first.user_id).toBe(userA);
    expect(await left(pool)).toEqual({
      pid: first.pid,
      user_id: null,
      key: "",
      token: "",
      marker: "",
      leftover: "",
    });
    const next = await withActor(tokenB, async (tx) => (await tx.query<Who>(WHO)).rows[0]!);
    expect(next).toMatchObject({ pid: first.pid, user_id: userB });
    const anonymous = await withActor(null, async (tx) => (await tx.query<Who>(WHO)).rows[0]!);
    expect(anonymous).toMatchObject({ pid: first.pid, user_id: null, key: "" });
  });

  it("after fn fails, and its write is rolled back", async () => {
    const { pool, withActor } = counted();
    const name = `fails-${randomUUID()}`;
    let pid = 0;
    await expect(
      withActor(tokenA, async (tx) => {
        pid = (await tx.query<Who>(WHO)).rows[0]!.pid;
        await tx.query(`INSERT INTO ${SCHEMA}.note (name) VALUES ($1)`, [name]);
        await tx.query("SELECT set_config('app.leftover', 'x', false)");
        throw new Error("fn failed");
      }),
    ).rejects.toThrow("fn failed");
    expect(await rows(name)).toBe(0);
    expect(await left(pool)).toEqual({
      pid,
      user_id: null,
      key: "",
      token: "",
      marker: "",
      leftover: "",
    });
  });

  it("after COMMIT fails, which is not reported as saved", async () => {
    const { pool, trips, withActor } = counted();
    const name = `commit-${randomUUID()}`;
    let pid = 0;
    await expect(
      withActor(tokenA, async (tx) => {
        pid = (await tx.query<Who>(WHO)).rows[0]!.pid;
        // The deferred key is checked at COMMIT, inside the exit round trip.
        await tx.query(`INSERT INTO ${SCHEMA}.note (name) VALUES ($1), ($1)`, [name]);
        await tx.query("SELECT set_config('app.leftover', 'x', false)");
        return "saved";
      }),
    ).rejects.toMatchObject({ code: "23505" });
    expect(await rows(name)).toBe(0);
    // Entry, fn's three statements, exit, then ROLLBACK and the reset.
    expect(trips.count).toBe(6);
    expect(await left(pool)).toEqual({
      pid,
      user_id: null,
      key: "",
      token: "",
      marker: "",
      leftover: "",
    });
    expect(
      (await withActor(tokenB, async (tx) => (await tx.query<Who>(WHO)).rows[0]!)).user_id,
    ).toBe(userB);
  });

  it.each([
    [
      "replaces the session key",
      "SELECT set_config('app.session_token_hash', encode(sha256(convert_to($1, 'UTF8')), 'hex'), true)",
      () => [tokenB],
    ],
    ["sets a raw token", "SELECT set_config('app.session_token', $1, true)", () => [tokenB]],
    ["switches role for the session", "SELECT set_config('role', 'ductus_app', false)", () => []],
  ])(
    "after the exit check refuses fn that %s: nothing is committed and the connection is closed",
    async (_name, statement, values) => {
      // The database itself refuses the COMMIT sent in the same round trip
      // as the check; the write must not be there.
      const { pool, withActor } = counted();
      const name = `refused-${randomUUID()}`;
      let pid = 0;
      await expect(
        withActor(tokenA, async (tx) => {
          pid = (await tx.query<Who>(WHO)).rows[0]!.pid;
          await tx.query(`INSERT INTO ${SCHEMA}.note (name) VALUES ($1)`, [name]);
          await tx.query(statement, values());
          return "saved";
        }),
      ).rejects.toThrow("changed inside fn");
      expect(await rows(name)).toBe(0);
      const after = await left(pool);
      expect(after.pid).not.toBe(pid);
      expect(after).toMatchObject({ user_id: null, key: "", token: "" });
    },
  );

  it("after the connection drops before the exit round trip", async () => {
    const { pool, withActor } = counted();
    const name = `dropped-${randomUUID()}`;
    let pid = 0;
    await expect(
      withActor(tokenA, async (tx) => {
        pid = (await tx.query<Who>(WHO)).rows[0]!.pid;
        await tx.query(`INSERT INTO ${SCHEMA}.note (name) VALUES ($1)`, [name]);
        await admin.query("SELECT pg_catalog.pg_terminate_backend($1)", [pid]);
        return "saved";
      }),
    ).rejects.toThrow();
    expect(await rows(name)).toBe(0);
    const next = await withActor(tokenB, async (tx) => (await tx.query<Who>(WHO)).rows[0]!);
    expect(next.pid).not.toBe(pid);
    expect(next.user_id).toBe(userB);
    expect(await left(pool)).toMatchObject({ user_id: null, key: "", token: "", marker: "" });
  });

  it("commits what fn wrote once the exit check passes", async () => {
    const { withActor } = counted();
    const name = `saved-${randomUUID()}`;
    await expect(
      withActor(tokenA, async (tx) => {
        await tx.query(`INSERT INTO ${SCHEMA}.note (name) VALUES ($1)`, [name]);
        return "saved";
      }),
    ).resolves.toBe("saved");
    expect(await rows(name)).toBe(1);
  });

  it("keeps interleaved actors apart on a pool of 2", async () => {
    const { withActor } = counted(2);
    const tokens = Array.from({ length: 30 }, (_, i) => [tokenA, tokenB, null][i % 3]!);
    const seen = await Promise.all(
      tokens.map((token) =>
        withActor(token, async (tx) => {
          const first = (await tx.query<Who>(WHO)).rows[0]!.user_id;
          await tx.query("SELECT pg_catalog.pg_sleep(0.002)");
          return [first, (await tx.query<Who>(WHO)).rows[0]!.user_id];
        }),
      ),
    );
    const expected = (token: string | null) =>
      token === tokenA ? userA : token === tokenB ? userB : null;
    expect(seen).toEqual(tokens.map((token) => [expected(token), expected(token)]));
  });
});
