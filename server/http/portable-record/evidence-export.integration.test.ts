// NF-S-EVID-IZVOZ-SRV acceptance over HTTP: the route as server.ts mounts it
// (createEvidenceExportRouteFor: the real reader, service, builder and ZIP)
// over a fake database that answers as RLS does. The owner gets the same
// checked ZIP every time, before any submission; another student, a teacher
// of the work and an unknown work get the same 404 (C-23); an owner's empty
// work is a checked export with no segments. Every token, id and text is
// invented (server/evidence/evidence-export/export.fixture.ts).
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { messagesHr } from "../../../locales/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { canonicalizeJcs, verifyCanonicalEvidencePayloadV2 } from "../../domain/index.ts";
import { EVIDENCE_EXPORT_FILES, verifyEvidenceExport } from "../../evidence/index.ts";
import {
  DOMAIN,
  INSTITUTION,
  signedRecord,
  type SignedRecord,
} from "../../evidence/evidence-export/export.fixture.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createEvidenceExportRouteFor } from "./evidence-export.ts";

const ORIGIN = "https://demo-fakultet.invalid";
const OWNER = "a".repeat(43);
const OTHER_STUDENT = "b".repeat(43);
const TEACHER = "c".repeat(43);
const EMPTY_WORK = "rad-demo-prazan-0001";
const EMPTY_PACKAGE = "paket-demo-prazan-0001";
const cookie = (token: string) => ({ cookie: `__Host-ductus_session=${token}` });
const PATH = (id: string) => `/api/v1/student/works/${encodeURIComponent(id)}/evidence-export`;

type Row = Record<string, unknown>;

async function hashes(record: SignedRecord): Promise<string[]> {
  return Promise.all(
    record.segments.map(async (bytes) => {
      const verified = await verifyCanonicalEvidencePayloadV2(bytes);
      if (!verified.ok) throw new Error("fixture");
      return verified.sha256;
    }),
  );
}

/**
 * The reads as PostgreSQL answers them under the web role: RLS shows each
 * session only its own packages, segments and receipts, so only OWNER sees
 * the work; the others are signed in and see nothing of it.
 */
function fakeDatabase(record: SignedRecord, segmentHashes: readonly string[]): WithActor {
  return (async (token, fn) => {
    const tx: ActorTransaction = {
      async query(sql, values) {
        let rows: Row[] = [];
        if (sql.includes("app.current_user_id()")) {
          const known = [OWNER, OTHER_STUDENT, TEACHER].includes(token ?? "");
          rows = [{ userId: known ? "2a7e9c41-8b5d-4f36-a1c2-3d4e5f6a7b8c" : null }];
        } else if (sql.includes("FROM evidence.package")) {
          if (token === OWNER && values?.[0] === record.documentId) {
            rows = [
              { packageId: record.evidencePackageId, institutionId: INSTITUTION, domainId: DOMAIN },
            ];
          } else if (token === OWNER && values?.[0] === EMPTY_WORK) {
            rows = [{ packageId: EMPTY_PACKAGE, institutionId: INSTITUTION, domainId: DOMAIN }];
          }
        } else if (sql.includes("FROM evidence.segment")) {
          if (token === OWNER && values?.[0] === record.evidencePackageId) {
            rows = segmentHashes.map((segmentHash, i) => ({
              segmentHash,
              payload: canonicalizeJcs(record.receipts[i]!.payload as never),
              signature: record.receipts[i]!.signature,
            }));
          }
        } else if (sql.includes("FROM evidence.signing_key")) {
          if (token === OWNER) {
            rows = record.keys.map((key) => ({
              key_id: key.keyId,
              key_version: key.keyVersion,
              evidence_domain_id: key.evidenceDomainId,
              purpose: key.purpose,
              algorithm: key.algorithm,
              key_base64url: key.keyBase64Url,
              valid_from: key.validFrom,
              valid_to: key.validTo,
              revoked_at: key.revokedAt,
            }));
          }
        } else if (sql.includes("app.read_replay_checkpoints")) {
          if (token === OWNER && values?.[1] === record.initialDocumentHash) {
            rows = [{ body: record.initialDocument }];
          }
        } else if (sql.includes("app.work_event_explanations")) {
          rows = [];
        } else {
          throw new Error(`unexpected statement: ${sql.slice(0, 40)}`);
        }
        return { rows: rows as never[], rowCount: rows.length };
      },
    };
    return fn(tx);
  }) as WithActor;
}

function storeOf(
  record: SignedRecord,
  segmentHashes: readonly string[],
): InstitutionEvidencePayloadReader {
  const objects = new Map(segmentHashes.map((hash, i) => [hash, record.segments[i]!]));
  return {
    readImmutable: async ({ institutionId, evidencePackageId, segmentHash }) => {
      const bytes = objects.get(segmentHash);
      return institutionId === INSTITUTION &&
        evidencePackageId === record.evidencePackageId &&
        bytes !== undefined
        ? { status: "found", bytes }
        : { status: "not_found" };
    },
  };
}

let running: Running | undefined;

async function start() {
  const record = await signedRecord();
  const segmentHashes = await hashes(record);
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createEvidenceExportRouteFor(
        { withActor: fakeDatabase(record, segmentHashes) },
        { payloads: storeOf(record, segmentHashes) },
      ),
    ],
  });
  return { host: `http://127.0.0.1:${running.port}`, record };
}

afterEach(async () => {
  await running?.close();
  running = undefined;
});

describe("student.evidence-export.get", () => {
  it("gives the owner the same checked ZIP every time, marked as not a submission", async () => {
    const { host, record } = await start();
    const first = await fetch(host + PATH(record.documentId), { headers: cookie(OWNER) });
    const second = await fetch(host + PATH(record.documentId), { headers: cookie(OWNER) });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("application/zip");
    expect(first.headers.get("content-disposition")).toBe(
      'attachment; filename="evidencija-rada.zip"',
    );
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    const bytes = new Uint8Array(await first.arrayBuffer());
    expect(Buffer.from(await second.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    expect(first.headers.get("x-content-sha256")).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    const files = unzipStored(bytes);
    expect(await verifyEvidenceExport(files)).toMatchObject({
      ok: true,
      documentId: record.documentId,
      segments: record.segments.length,
    });
    const notice = new TextDecoder().decode(files.get(EVIDENCE_EXPORT_FILES.notice));
    expect(notice).toContain(messagesHr.evidenceExport.notSubmission);
    expect(notice).toContain(messagesHr.evidenceExport.integrity);
    expect(files.has(EVIDENCE_EXPORT_FILES.initialDocument)).toBe(true);
  });

  it("answers another student, a teacher of the work and an unknown work with the same 404", async () => {
    const { host, record } = await start();
    const answers = await Promise.all([
      fetch(host + PATH(record.documentId), { headers: cookie(OTHER_STUDENT) }),
      fetch(host + PATH(record.documentId), { headers: cookie(TEACHER) }),
      fetch(host + PATH("rad-koji-ne-postoji"), { headers: cookie(OWNER) }),
    ]);
    const bodies = await Promise.all(answers.map(async (a) => [a.status, (await a.json()) as Row]));
    for (const [status, body] of bodies) {
      expect(status).toBe(404);
      expect(body).toMatchObject({ code: "not_found" });
    }
  });

  it("exports an owner's empty work as a checked export with no segments", async () => {
    const { host } = await start();
    const answer = await fetch(host + PATH(EMPTY_WORK), { headers: cookie(OWNER) });
    expect(answer.status).toBe(200);
    const files = unzipStored(new Uint8Array(await answer.arrayBuffer()));
    expect(await verifyEvidenceExport(files)).toMatchObject({ ok: true, head: null, segments: 0 });
  });

  it("refuses without a session (401) and a cross-site request (403)", async () => {
    const { host, record } = await start();
    expect((await fetch(host + PATH(record.documentId))).status).toBe(401);
    const unknown = await fetch(host + PATH(record.documentId), {
      headers: cookie("d".repeat(43)),
    });
    expect(unknown.status).toBe(401);
    const crossSite = await fetch(host + PATH(record.documentId), {
      headers: { ...cookie(OWNER), "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.status).toBe(403);
  });
});
