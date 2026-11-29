import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";

import type { Pool, PoolClient, QueryConfig, QueryResultRow } from "pg";

/**
 * A query handle that lives for one withActor transaction. It is the only
 * thing application code gets: no pool, no client, no way to keep a
 * connection.
 */
export type ActorTransaction = {
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: Row[]; rowCount: number }>;
};

/**
 * Runs `fn` in one transaction in which `app.current_actor()` answers for the
 * session behind `token` (docs/BACKEND.md 4.3). `token` is the raw value of
 * the session cookie, or null when there is none. The identity is never a
 * parameter: a caller cannot name a user, only present a token.
 */
export type WithActor = <T>(
  token: string | null | undefined,
  fn: (tx: ActorTransaction) => Promise<T>,
) => Promise<T>;

// Same format as identity.open_session: 32 random bytes in base64url. Anything
// else is anonymous and nothing of it is sent to the database, so a malformed
// cookie can neither raise an error that echoes it nor reach a log.
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** Lowercase hex SHA-256 of the UTF-8 bytes of `value`. */
const sha256Hex = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/**
 * The statement timeout of the entry statement, the only one that carries the
 * session key. It is cancelled before any duration logging of at least twice
 * this value can write it (log-settings.ts).
 */
export const ENTER_TIMEOUT_MS = 1000;

// The token itself never goes to the database (SRV-WITHACTOR-LOG). withActor
// sends its SHA-256, the value identity.session stores as token_hash, and
// app.session_key() looks that up. Before the entry statement the timeout in
// force is saved, so the entry statement can give it back for fn, and the
// entry timeout is set. The four statements go in one round trip (Batch), and
// PostgreSQL starts each statement's timeout afresh, also between statements
// of one round trip, so the entry statement runs under ENTER_TIMEOUT_MS.
const BEGIN_SQL = "BEGIN ISOLATION LEVEL READ COMMITTED";
const SAVE_TIMEOUT_SQL =
  "SELECT pg_catalog.set_config('app.with_actor_timeout', pg_catalog.current_setting('statement_timeout'), true)";
const ENTER_TIMEOUT_SQL = `SET LOCAL statement_timeout = ${ENTER_TIMEOUT_MS}`;

// The configuration lock (F-018): the connection must be a login with none of
// SUPERUSER, BYPASSRLS, CREATEROLE, CREATEDB and REPLICATION, whose one
// membership is a direct grant of ductus_app, inherited and without ADMIN
// OPTION, and which is the role it authenticated as with no role switched for
// the session. The grant must exist: pg_has_role answers true for ductus_app
// itself, which has no membership rows, so a LOGIN on the group role would
// otherwise pass.
// pg_stat_activity keeps the role that authenticated, which SET SESSION
// AUTHORIZATION does not change: a superuser connection that took on an app
// login's name would otherwise pass and could RESET back to superuser inside
// fn. The exit check runs the same statement, so an attribute or membership
// given to the login while fn runs rolls the transaction back. It sees such a
// change only under READ COMMITTED, which withActor states in BEGIN: under a
// connection default of REPEATABLE READ or SERIALIZABLE the catalogue would be
// read from the snapshot taken at the entry check.
// Provisioning keeps app logins this way (db/local/app-login.sql, pgTAP 010).
const APP_ROLE_SQL = `
(SELECT NOT r.rolsuper AND NOT r.rolbypassrls
        AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
        AND pg_catalog.pg_has_role(r.oid, 'ductus_app', 'USAGE')
        AND EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m
                     WHERE m.member = r.oid
                       AND m.roleid = 'ductus_app'::pg_catalog.regrole
                       AND m.inherit_option AND NOT m.admin_option)
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m
                         WHERE m.member = r.oid
                           AND (m.roleid <> 'ductus_app'::pg_catalog.regrole OR m.admin_option))
   FROM pg_catalog.pg_roles r
   JOIN pg_catalog.pg_stat_activity a ON a.usesysid = r.oid
  WHERE a.pid = pg_catalog.pg_backend_pid()
    AND r.rolname = session_user AND session_user = current_user)`;

// One statement sets the session key, marks the transaction, checks the
// connection and gives fn its statement timeout back. `true` makes every
// setting transaction-local (SET LOCAL); a session-level value would follow
// the pooled connection to the next request. Both session settings are set on
// every call, also for anonymous: app.session_token is always '', so a raw
// token left on the connection by anything else is overridden for the whole
// transaction, and app.session_token_hash is the key or ''.
const ENTER_ACTOR_SQL = `
SELECT pg_catalog.set_config('app.session_token', '', true) = ''
       AND pg_catalog.set_config('app.session_token_hash', $1, true) IS NOT NULL
       AND pg_catalog.set_config('app.with_actor_tx', $2, true) = $2
       AND pg_catalog.set_config('statement_timeout',
             pg_catalog.current_setting('app.with_actor_timeout'), true) IS NOT NULL AS token_set,
       ${APP_ROLE_SQL} AS app_role`;

// Before COMMIT: the marker is gone if the transaction that withActor began
// has ended, the key differs if fn replaced it (compared by its own SHA-256,
// so this statement, which runs under fn's timeout, never carries the key),
// a raw token is there if fn set one, and the lock is checked again in case fn
// changed role.
// COMMIT follows in the same round trip, so the statement refuses it itself:
// unless both checks are true (NULL included) it divides by zero, and an
// error makes PostgreSQL skip every statement after it up to the Sync. The
// transaction is then aborted and nothing is committed. withActor still reads
// the answer and refuses a false check as before.
const EXIT_ACTOR_SQL = `
SELECT checks.same_tx, checks.app_role,
       pg_catalog.int4div(1, CASE WHEN checks.same_tx AND checks.app_role THEN 1 ELSE 0 END) AS committable
  FROM (SELECT pg_catalog.current_setting('app.with_actor_tx', true) IS NOT DISTINCT FROM $1
               AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                     pg_catalog.current_setting('app.session_token_hash', true), 'UTF8')), 'hex')
                   IS NOT DISTINCT FROM $2
               AND pg_catalog.current_setting('app.session_token', true) IS NOT DISTINCT FROM '' AS same_tx,
               ${APP_ROLE_SQL} AS app_role) AS checks`;

// The SQLSTATE of the exit statement's refusal (division_by_zero).
const EXIT_REFUSED = "22012";

// fn may read and change data, nothing else. Transaction control (BEGIN,
// COMMIT, SAVEPOINT ...) and session state (SET, RESET, DISCARD, PREPARE,
// LISTEN ...) are refused before they reach the database, because either can
// outlive the transaction on a pooled connection. One statement per call is
// enforced by the extended protocol, so only the first keyword matters.
const ALLOWED_STATEMENTS = new Set([
  "SELECT",
  "WITH",
  "INSERT",
  "UPDATE",
  "DELETE",
  "MERGE",
  "VALUES",
  "TABLE",
  "CALL",
]);

/** The first keyword of `text` after whitespace, comments and parentheses, upper-cased; "" if there is none. */
export function leadingKeyword(text: string): string {
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (" \t\n\r\f\v(".includes(char)) {
      at += 1;
    } else if (text.startsWith("--", at)) {
      // A line comment ends at \n or \r, as in the PostgreSQL scanner.
      const end = text.slice(at).search(/[\n\r]/);
      if (end === -1) return "";
      at += end + 1;
    } else if (text.startsWith("/*", at)) {
      // PostgreSQL block comments nest.
      let depth = 0;
      do {
        if (text.startsWith("/*", at)) {
          depth += 1;
          at += 2;
        } else if (text.startsWith("*/", at)) {
          depth -= 1;
          at += 2;
        } else if (at >= text.length) {
          return "";
        } else {
          at += 1;
        }
      } while (depth > 0);
    } else {
      return /^[A-Za-z]+/.exec(text.slice(at))?.[0].toUpperCase() ?? "";
    }
  }
  return "";
}

/** One statement of a batch and its bind values. */
type Step = { readonly text: string; readonly values?: readonly string[] };
/** What one statement of a batch answered: its command tag and rows, every value as text. */
type StepResult = { command: string; rows: Record<string, string | null>[] };
/** The statements of a batch that completed, and the error that stopped the rest, if any. */
type BatchOutcome = { results: StepResult[]; error?: Error };

// The part of pg's connection a batch writes to (pg/lib/connection.js).
type Wire = {
  parse(message: { text: string; name: string; types: number[] }): void;
  bind(message: { portal: string; statement: string; values: readonly string[] }): void;
  describe(message: { type: "P"; name: string }): void;
  execute(message: { portal: string; rows: number }): void;
  sync(): void;
  stream?: { cork?: () => void; uncork?: () => void };
};

/**
 * Statements sent in one round trip (SRV-WITHACTOR-PUTOVANJA): Parse, Bind,
 * Describe and Execute of each in the extended protocol, then one Sync.
 * PostgreSQL runs them in order and, after an error, skips every statement up
 * to the Sync; a statement in an explicit transaction block that follows an
 * error therefore never runs. Values stay bind parameters, never statement
 * text (log-settings.ts). pg takes this as a custom query (as pg-cursor does)
 * and hands it the backend's messages up to ReadyForQuery.
 */
class Batch {
  readonly steps: readonly Step[];
  private readonly results: StepResult[] = [];
  private fields: string[] = [];
  private rows: Record<string, string | null>[] = [];
  private settled = false;
  // pg replaces this with its own wrapper (query_timeout), so it is called
  // through the property.
  callback: (error: Error | null) => void;

  constructor(steps: readonly Step[], done: (outcome: BatchOutcome) => void) {
    this.steps = steps;
    this.callback = (error) => {
      if (this.settled) return;
      this.settled = true;
      done(error ? { results: this.results, error } : { results: this.results });
    };
  }

  submit(connection: Wire): void {
    connection.stream?.cork?.();
    try {
      for (const step of this.steps) {
        connection.parse({ text: step.text, name: "", types: [] });
        connection.bind({ portal: "", statement: "", values: step.values ?? [] });
        connection.describe({ type: "P", name: "" });
        connection.execute({ portal: "", rows: 0 });
      }
      connection.sync();
    } finally {
      connection.stream?.uncork?.();
    }
  }

  handleRowDescription(message: { fields: { name: string }[] }): void {
    this.fields = message.fields.map((field) => field.name);
    this.rows = [];
  }

  handleDataRow(message: { fields: unknown[] }): void {
    const row: Record<string, string | null> = {};
    this.fields.forEach((name, at) => {
      const value = message.fields[at];
      row[name] = value === null || value === undefined ? null : String(value);
    });
    this.rows.push(row);
  }

  handleCommandComplete(message: { text: string }): void {
    this.results.push({ command: message.text, rows: this.rows });
    this.fields = [];
    this.rows = [];
  }

  handleEmptyQuery(): void {
    this.results.push({ command: "", rows: [] });
  }

  handlePortalSuspended(): void {}

  handleCopyInResponse(connection: { sendCopyFail(message: string): void }): void {
    connection.sendCopyFail("withActor: COPY is not supported");
  }

  handleCopyData(): void {}

  handleError(error: Error): void {
    this.callback(error);
  }

  handleReadyForQuery(): void {
    this.callback(null);
  }
}

/** Sends `steps` in one round trip; resolves with what completed, never rejects. */
function runBatch(
  client: Pick<PoolClient, "query">,
  steps: readonly Step[],
): Promise<BatchOutcome> {
  return new Promise((resolve) => {
    (client.query as (query: Batch) => unknown)(new Batch(steps, resolve));
  });
}

/** Command tag without the row count ("SELECT 1" → "SELECT"). */
const tag = (result: StepResult | undefined) => result?.command.split(" ")[0];

// Set while fn runs. A withActor inside fn would take a second connection
// with its own transaction: it would commit apart from the outer one and can
// wait forever for a connection that the outer call holds. The store follows
// the async context, so a callback on a promise created before fn (a .then on
// it inside fn) runs outside the store and is not caught here. A
// continuation made inside fn keeps the store after the call ends, so the
// store holds a flag that the call clears once its connection is back: a call
// left behind by fn and run later is a transaction of its own, not nested
// (F-022). The flag is shared by every pool, because a nested call on another
// pool would still commit apart from the outer one.
const insideActor = new AsyncLocalStorage<{ active: boolean }>();

export function createWithActor(pool: Pick<Pool, "connect">): WithActor {
  return async function withActor(token, fn) {
    if (insideActor.getStore()?.active)
      throw new Error("withActor: nested call inside a withActor transaction");
    const scope = { active: true };
    const sessionKey =
      typeof token === "string" && TOKEN_FORMAT.test(token) ? sha256Hex(token) : "";
    const sessionKeyCheck = sha256Hex(sessionKey);
    const marker = randomUUID();
    const client = await pool.connect();
    let open = false;
    // Set when the connection may carry state from this call: it is closed
    // instead of going back to the pool.
    let connectionError: Error | undefined;
    // A connection that drops while it is checked out emits "error" with no
    // query to reject; unhandled, that ends the process. The query in flight
    // or the next one fails on its own, and the connection is not pooled.
    const onConnectionError = (error: Error) => {
      connectionError ??= error;
    };
    client.on("error", onConnectionError);

    const tx: ActorTransaction = {
      async query(text, values) {
        // A handle kept past its transaction would otherwise run on a
        // connection that by then serves another actor.
        if (!open) throw new Error("withActor: the transaction has ended");
        const keyword = leadingKeyword(String(text));
        if (!ALLOWED_STATEMENTS.has(keyword)) {
          throw new Error(
            `withActor: ${keyword || "this"} statement is not allowed in a withActor transaction`,
          );
        }
        // queryMode is in pg but not in its type definitions. Without values
        // the key is left out (exactOptionalPropertyTypes), as undefined was.
        const config: QueryConfig & { queryMode: "extended" } = {
          text,
          ...(values === undefined ? {} : { values: [...values] }),
          queryMode: "extended",
        };
        const result = await client.query(config);
        return { rows: result.rows, rowCount: result.rowCount ?? 0 };
      },
    };

    // Set once DISCARD ALL has run after this call's transaction ended.
    let reset = false;
    try {
      const entry = await runBatch(client, [
        { text: BEGIN_SQL },
        { text: SAVE_TIMEOUT_SQL },
        { text: ENTER_TIMEOUT_SQL },
        { text: ENTER_ACTOR_SQL, values: [sessionKey, marker] },
      ]);
      if (entry.error) throw entry.error;
      const entered = entry.results[3]?.rows[0];
      if (entered?.token_set !== "t" || entered?.app_role !== "t") {
        connectionError = new Error("withActor: the database connection is not a ductus_app login");
        throw connectionError;
      }
      open = true;
      const value = await insideActor.run(scope, () => fn(tx));
      open = false;
      // The exit check, COMMIT and the reset in one round trip. COMMIT runs
      // only if the check passed (EXIT_ACTOR_SQL), and DISCARD ALL only after
      // COMMIT ended the transaction: it begins a transaction of its own,
      // which it may.
      const exit = await runBatch(client, [
        { text: EXIT_ACTOR_SQL, values: [marker, sessionKeyCheck] },
        { text: "COMMIT" },
        { text: "DISCARD ALL" },
      ]);
      const [checked, committed, discarded] = exit.results;
      if (!checked) {
        const code = (exit.error as { code?: unknown } | undefined)?.code;
        // An error that fn swallowed has aborted the transaction.
        if (code === "25P02") {
          throw new Error("withActor: the transaction was rolled back", { cause: exit.error });
        }
        if (code !== EXIT_REFUSED) throw exit.error ?? new Error("withActor: no exit check");
      }
      if (checked?.rows[0]?.same_tx !== "t" || checked.rows[0]?.app_role !== "t") {
        connectionError = new Error(
          "withActor: the transaction, the session key or the role changed inside fn",
        );
        throw connectionError;
      }
      // A COMMIT that failed (a deferred constraint) has rolled back.
      if (!committed) throw exit.error ?? new Error("withActor: COMMIT did not complete");
      // COMMIT of a transaction that a swallowed error has aborted succeeds
      // and answers ROLLBACK. That must not look like a saved change.
      if (tag(committed) !== "COMMIT") {
        reset = discarded !== undefined;
        throw new Error("withActor: the transaction was rolled back");
      }
      // fn's own SELECT can set a parameter for the whole session
      // (set_config with is_local false, also inside an SQL function) or take a
      // session-level advisory lock; COMMIT keeps both and ROLLBACK keeps the
      // lock. No check before COMMIT sees every such change, so every
      // connection is reset before it goes back to the pool: DISCARD ALL
      // restores each parameter to its login value and drops locks, plans,
      // temporary objects and sequence state. A connection it cannot reset is
      // closed. The outcome of the transaction stands either way.
      if (!discarded) connectionError ??= exit.error ?? new Error("withActor: DISCARD ALL failed");
      reset = true;
      return value;
    } catch (error) {
      open = false;
      if (connectionError) {
        // Closed anyway; the rollback only spares the server the wait.
        await client.query("ROLLBACK").catch(() => undefined);
      } else if (!reset) {
        // ROLLBACK and the reset in one round trip. A ROLLBACK that fails
        // leaves the connection state unknown, and the reset behind it never
        // runs: either way the connection must not go back to the pool.
        const rollback = await runBatch(client, [{ text: "ROLLBACK" }, { text: "DISCARD ALL" }]);
        if (rollback.results.length < 2) {
          connectionError ??= rollback.error ?? new Error("withActor: rollback failed");
        }
      }
      throw error;
    } finally {
      client.removeListener("error", onConnectionError);
      client.release(connectionError);
      scope.active = false;
    }
  };
}
