import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../../database/index.ts";
import {
  createDatabases,
  createLayers,
  createNotificationsArchiveRoutesFor,
  startServer,
} from "../index.ts";

import { createNotificationsRoutesFor } from "./index.ts";

// NF-N-OBAV-SRV over the live database roles (migration 20261221830000): a revision sent for review,
// a mentorship request and a submission tell the teacher of the work (or the teacher asked), once,
// and nobody else; the new list shows them to that teacher only, and they can be archived and
// muted. Fixture tokens of institution.inc: A Vesna (teacher of K1), B Marko (teacher of K2),
// C Iva (administrator), D Ana and E Dora (students of K1), J Tomo (fak-b). Every person, work and
// text is invented.
const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ANA = "00000000-0000-4000-8000-000000000104";
const VESNA = "00000000-0000-4000-8000-000000000101";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const SUBMISSION = "00000000-0000-4000-8000-0000000005e1";

type Row = { id: string; kind: string; targetId: string; studentId: string; archivedAt: unknown };

it("tells the teacher of the work of a revision, a mentorship request and a submission, once", async () => {
  const db = await createTestDatabase("main", { authority: true });
  try {
    await db.exec(readFileSync(new URL("institution.inc", FIXTURES), "utf8"));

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
    const token = (actor: string) => actor.repeat(43);
    const count = async (kind: string) =>
      Number(
        (
          await db.query<{ n: string }>(
            // Only the fixture's institution: a seeded database holds notices of its own.
            "SELECT count(*) AS n FROM institution.notification WHERE kind = $1 AND institution_id = $2",
            [kind, FAK_A],
          )
        ).rows[0]?.n,
      );

    const server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: [
        ...createNotificationsRoutesFor({ withActor }),
        ...createNotificationsArchiveRoutesFor({ withActor }),
      ],
    });
    const base = `http://127.0.0.1:${server.port}/api/v1/notifications`;
    const headers = (actor: string) => ({
      cookie: `__Host-ductus_session=${token(actor)}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    });
    const list = async (actor: string, suffix = "") => {
      const response = await fetch(`${base}/work-events${suffix}`, { headers: headers(actor) });
      return {
        status: response.status,
        rows:
          response.status === 200
            ? ((await response.json()) as { notifications: Row[] }).notifications
            : [],
      };
    };
    const kinds = async (actor: string) => (await list(actor)).rows.map((row) => row.kind);
    try {
      for (const actor of ["A", "B", "C", "D", "E", "J"]) expect(await kinds(actor)).toEqual([]);

      // 1. Ana sends a revision of her work on Z1 for review (the send record, as send_revision
      // writes it); Vesna, the teacher of K1, is told.
      const sendRevision = (id: string, round: number) =>
        db.query(
          `INSERT INTO collaboration.revision_send
             (id, institution_id, assignment_id, owner_id, document_id, round, answered_seq)
           VALUES ($1, $2, $3, $4, 'doc-izmisljeni-rad', $5::integer, $6::bigint)`,
          [id, FAK_A, Z1, ANA, round, round],
        );
      await sendRevision("00000000-0000-4000-8000-0000000005d1", 1);
      expect(await count("revision_sent")).toBe(1);
      const sent = await list("A");
      expect(sent.status).toBe(200);
      expect(sent.rows).toEqual([
        expect.objectContaining({ kind: "revision_sent", targetId: Z1, studentId: ANA }),
      ]);
      for (const other of ["B", "C", "D", "E", "J"]) expect(await kinds(other)).toEqual([]);

      // 2. Ana asks Vesna to be her mentor: only Vesna is told; withdrawn, it leaves her list.
      const asked = await withActor(token("D"), (tx) =>
        tx.query<{ id: string }>(
          "SELECT institution.request_mentorship($1, 'bachelor_thesis') AS id",
          [VESNA],
        ),
      );
      const requestId = asked.rows[0]!.id;
      expect(await count("mentorship_requested")).toBe(1);
      // One test transaction: both rows have the same time, so the order is by id.
      expect((await list("A")).rows.map((r) => [r.kind, r.targetId, r.studentId]).sort()).toEqual([
        ["mentorship_requested", requestId, ANA],
        ["revision_sent", Z1, ANA],
      ]);
      for (const other of ["B", "C", "D", "E", "J"]) expect(await kinds(other)).toEqual([]);

      // 3. A submission through the evidence path tells Vesna once; a repeat writes nothing. The
      // receipt here has no evidence.submission row, so the list leaves it out (record gone).
      const notify = async () => {
        await db.exec("SET LOCAL ROLE ductus_evidence");
        try {
          await db.query("SELECT app.notify_submission_owner($1, $2, $3)", [SUBMISSION, ANA, Z1]);
        } finally {
          await db.exec("RESET ROLE");
        }
      };
      await notify();
      await notify();
      expect(await count("submission_received")).toBe(1);
      expect(await count("submission_recorded")).toBe(1);
      const recipients = await db.query<{ recipient_id: string }>(
        "SELECT recipient_id FROM institution.notification WHERE kind = 'submission_received' AND institution_id = $1",
        [FAK_A],
      );
      expect(recipients.rows).toEqual([{ recipient_id: VESNA }]);
      expect((await kinds("A")).sort()).toEqual(["mentorship_requested", "revision_sent"]);

      // The old inbox leaves the new kinds out; another account's notification is no cursor.
      const inbox = await fetch(base, { headers: headers("A") });
      expect(inbox.status).toBe(200);
      const old = ((await inbox.json()) as { notifications: { kind: string }[] }).notifications;
      expect(old.map((n) => n.kind)).not.toContain("revision_sent");
      const revision = (await list("A")).rows.find((r) => r.kind === "revision_sent")!;
      expect((await list("E", `?before=${revision.id}`)).status).toBe(404);
      expect((await list("A", `?before=${revision.id}`)).status).toBe(200);

      // 4. Archive: only the recipient; the list gives the state.
      const archive = (actor: string) =>
        fetch(`${base}/${revision.id}/archive`, { method: "POST", headers: headers(actor) });
      expect((await archive("E")).status).toBe(404);
      expect((await archive("B")).status).toBe(404);
      expect((await archive("A")).status).toBe(204);
      expect((await list("A")).rows.find((r) => r.id === revision.id)?.archivedAt).toEqual(
        expect.any(String),
      );

      // 5. Mute: the -all pair takes a new kind; the published pair neither shows nor drops it.
      const put = (actor: string, path: string, kinds: string[]) =>
        fetch(`${base}/${path}`, {
          method: "PUT",
          headers: headers(actor),
          body: JSON.stringify({ kinds }),
        });
      const putAll = await put("A", "muted-kinds/all", ["revision_sent"]);
      expect(putAll.status).toBe(200);
      expect(await putAll.json()).toEqual({ kinds: ["revision_sent"] });
      const putOld = await put("A", "muted-kinds", ["deadline_reminder"]);
      expect(await putOld.json()).toEqual({ kinds: ["deadline_reminder"] });
      const getOld = await fetch(`${base}/muted-kinds`, { headers: headers("A") });
      expect(await getOld.json()).toEqual({ kinds: ["deadline_reminder"] });
      const getAll = await fetch(`${base}/muted-kinds/all`, { headers: headers("A") });
      expect(await getAll.json()).toEqual({ kinds: ["deadline_reminder", "revision_sent"] });

      // A second round of the same work is a new event and tells again.
      await sendRevision("00000000-0000-4000-8000-0000000005d2", 2);
      expect(await count("revision_sent")).toBe(2);
    } finally {
      await server.close();
    }
  } finally {
    await db.close();
  }
}, 60_000);
