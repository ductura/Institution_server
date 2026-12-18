// PRILOG-CRTEZ-VERZIJE-SRV over real PostgreSQL with RLS as ductus_app: the
// port's parameters and column names match the RPCs of migration
// 20261224600000. Ana records a drawing and its next version, a stale version
// is a conflict, Ana and the teacher of the course list and read them, another
// student reads nothing. Fixture db/main/tests/fixtures/institution.inc; every
// person, work, hash and storage reference here is invented.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createTestDatabase, type TestDatabase } from "../../../test-support/database/index.ts";
import type { WithActor } from "../index.ts";

import { createDrawingAttachments, type DrawingVersionInput } from "./drawing-attachments.ts";

const FIXTURES = new URL("../../../db/main/tests/fixtures/", import.meta.url);
const institution = readFileSync(new URL("institution.inc", FIXTURES), "utf8");

// Tokens of institution.inc: one letter per person, in the order of their ids.
const TOKEN = { vesna: "A".repeat(43), ana: "D".repeat(43), dora: "E".repeat(43) };

function input(sha: string, display: boolean, summary: string): DrawingVersionInput {
  return {
    fileName: "tlocrt.dxf",
    file: { format: "dxf", byteSize: 64, sha256: sha.repeat(64), storageRef: `crtezi/${sha}` },
    display: display
      ? { format: "png", byteSize: 10, sha256: "f".repeat(64), storageRef: `prikazi/${sha}` }
      : null,
    summary,
  };
}

// Fixture writes and reads share the rollback-only test transaction.
function actorOver(db: TestDatabase): WithActor {
  return async (token, run) => {
    await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
    await db.exec("SET LOCAL ROLE ductus_app");
    try {
      return await run({
        async query<Row>(text: string, values?: readonly unknown[]) {
          const { rows } = await db.query<Row>(text, [...(values ?? [])]);
          return { rows, rowCount: rows.length };
        },
      });
    } finally {
      await db.exec("RESET ROLE");
    }
  };
}

async function idOf(db: TestDatabase, name: string): Promise<string> {
  const { rows } = await db.query<{ val: string }>("SELECT val FROM ref WHERE name = $1", [name]);
  return rows[0]!.val;
}

describe("drawing attachments over PostgreSQL", () => {
  it("records, lists and reads versions through the RPCs", async () => {
    const db = await createTestDatabase("main", { authority: true });
    try {
      await db.exec(institution);
      const z1 = await idOf(db, "z1");
      const ana = await idOf(db, "ana");
      const port = createDrawingAttachments(actorOver(db));

      const added = await port.add(TOKEN.ana, z1, "Tlocrt prizemlja", input("a", true, "Prva"));
      expect(added).toMatchObject({ status: "added", title: "Tlocrt prizemlja", created: true });
      if (added.status !== "added") return;
      expect(added.version).toMatchObject({
        version: 1,
        fileName: "tlocrt.dxf",
        file: { format: "dxf", byteSize: 64, sha256: "a".repeat(64), storageRef: "crtezi/a" },
        display: { format: "png", byteSize: 10, storageRef: "prikazi/a" },
        summary: "Prva",
        recordedBy: ana,
      });
      const drawingId = added.drawingId;

      const next = await port.addVersion(TOKEN.ana, drawingId, 1, input("c", false, "Kote"));
      expect(next).toMatchObject({ status: "added", drawingId, created: true });
      expect(next.status === "added" && next.version.version).toBe(2);
      expect(next.status === "added" && next.version.display).toBeNull();
      expect(await port.addVersion(TOKEN.ana, drawingId, 1, input("d", false, "Druga"))).toEqual({
        status: "conflict",
      });
      expect(await port.addVersion(TOKEN.dora, drawingId, 2, input("d", false, "Tuđa"))).toEqual({
        status: "not_found",
      });

      for (const [token, student] of [
        [TOKEN.ana, null],
        [TOKEN.vesna, ana],
      ] as const) {
        const list = await port.list(token, z1, student);
        expect(list.status).toBe("read");
        if (list.status !== "read") continue;
        expect(list.drawings.map((d) => [d.id, d.versions.map((v) => v.version)])).toEqual([
          [drawingId, [1, 2]],
        ]);
      }
      expect(await port.list(TOKEN.dora, z1, ana)).toEqual({ status: "not_found" });

      const read = await port.read(TOKEN.vesna, drawingId, 1);
      expect(read).toMatchObject({
        status: "read",
        record: { drawingId, assignmentId: z1, studentId: ana, version: { version: 1 } },
      });
      const second = await port.read(TOKEN.ana, drawingId, 2);
      expect(second.status === "read" && second.record.version.display).toBeNull();
      expect(await port.read(TOKEN.ana, drawingId, 3)).toEqual({ status: "not_found" });
      expect(await port.read(TOKEN.dora, drawingId, 1)).toEqual({ status: "not_found" });
    } finally {
      await db.close();
    }
  }, 120_000);
});
