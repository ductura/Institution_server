// POST-SRV-MOJE-SESIJE on the real database, over real HTTP: the routes, the
// port and the migration's functions together. A person lists the own live
// sessions only; a closed session gets 401 on its very next request; another
// person's session is 404 and stays open; the calling session is 409; every
// close is one session_revoked record. Every person and institution is that
// of the shared pgTAP fixture; the extra sessions and the User-Agent are invented.
import { readFileSync } from "node:fs";

import { expect, it, vi } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import { createOwnSessionsPort, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createProfileSessionsRoutes } from "./index.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const ANA_ID = "00000000-0000-4000-8000-000000000104";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const ANA = "D".repeat(43); // student of fak-a
const DORA = "E".repeat(43); // student of fak-a
const TOMO = "J".repeat(43); // student of fak-b
const ANA_2 = "a".repeat(43); // Ana's second session, below
const ANA_3 = "b".repeat(43); // Ana's third session, below
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";

type Listed = { sessionId: string; browser: string; platform: string; current: boolean };

it("closes only the own sessions, and a closed session is 401 at once", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));
    for (const token of [ANA_2, ANA_3]) {
      await db.query(
        `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
         VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
        [token, ANA_ID, FAK_A],
      );
    }

    let queue: Promise<unknown> = Promise.resolve();
    const withOneActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<R>(sql: string, args?: readonly unknown[]) {
            const { rows } = await db.query<R>(sql, [...(args ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    const withActor: WithActor = (token, run) => {
      const next = queue.then(() => withOneActor(token, run));
      queue = next.catch(() => undefined);
      return next;
    };
    const record = vi.fn(() => ({ ok: true }) as never);
    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createProfileSessionsRoutes(createOwnSessionsPort(withActor), { record }),
    });
    const base = `http://127.0.0.1:${server.port}/api/v1/profile/sessions`;
    const headers = (token: string) => ({
      cookie: `__Host-ductus_session=${token}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "user-agent": FIREFOX_LINUX,
    });
    const list = async (token: string) => {
      const response = await fetch(base, { headers: headers(token) });
      return {
        status: response.status,
        sessions:
          response.status === 200
            ? ((await response.json()) as { sessions: Listed[] }).sessions
            : [],
      };
    };
    const close = async (token: string, sessionId: string) =>
      (await fetch(`${base}/${sessionId}/close`, { method: "POST", headers: headers(token) }))
        .status;
    const closeOthers = async (token: string) => {
      const response = await fetch(`${base}/close-others`, {
        method: "POST",
        headers: headers(token),
      });
      return {
        status: response.status,
        body: response.status === 200 ? await response.json() : null,
      };
    };

    try {
      // Ana lists her three live sessions, the calling one first; only the
      // calling session's device is noted, from its User-Agent.
      const fromSecond = await list(ANA_2);
      expect(fromSecond.status).toBe(200);
      expect(fromSecond.sessions.map((s) => [s.current, s.browser, s.platform])).toEqual([
        [true, "firefox", "linux"],
        [false, "unknown", "unknown"],
        [false, "unknown", "unknown"],
      ]);
      const second = fromSecond.sessions[0]!.sessionId;
      const fromFirst = await list(ANA);
      expect(fromFirst.sessions).toHaveLength(3);
      expect(fromFirst.sessions[0]!.current).toBe(true);
      const first = fromFirst.sessions[0]!.sessionId;
      expect(JSON.stringify(fromFirst)).not.toContain(ANA);

      // Another person's session is the same as none and stays open.
      const dora = (await list(DORA)).sessions;
      expect(dora).toHaveLength(1);
      expect(dora.map((s) => s.sessionId)).not.toContain(first);
      expect(await close(ANA, dora[0]!.sessionId)).toBe(404);
      expect(await close(TOMO, first)).toBe(404);
      expect((await list(DORA)).status).toBe(200);
      expect(await close(ANA, "not-a-session")).toBe(404);
      expect(await close(ANA, first)).toBe(409);
      expect(record).not.toHaveBeenCalled();

      // Ana closes her second session: its very next request is 401.
      expect(await close(ANA, second)).toBe(204);
      expect((await list(ANA_2)).status).toBe(401);
      expect((await closeOthers(ANA_2)).status).toBe(401);
      expect(await close(ANA_2, first)).toBe(401);
      expect(await close(ANA, second)).toBe(404);
      expect(record).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorKind: "account",
          actorId: ANA_ID,
          actorRole: "student",
          action: "session_revoked",
          subjectKind: "session",
          subjectId: second,
          sessionId: first,
        }),
      );

      // From her third session she closes every other: the first one goes,
      // the third stays, Dora's is untouched.
      expect(await closeOthers(ANA_3)).toEqual({ status: 200, body: { closed: 1 } });
      expect((await list(ANA)).status).toBe(401);
      expect((await list(ANA_3)).sessions.map((s) => s.current)).toEqual([true]);
      expect((await list(DORA)).status).toBe(200);
      expect(await closeOthers(ANA_3)).toEqual({ status: 200, body: { closed: 0 } });
      expect(record).toHaveBeenCalledTimes(2);
      expect(record).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: "session_revoked", subjectId: first }),
      );
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
});
