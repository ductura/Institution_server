// NF-S-EVID-IZVOZ-SRV acceptance over HTTP: the route as server.ts mounts it
// (createEvidenceExportRouteFor: the real reader, service, builder and ZIP)
// over a fake database that answers as RLS does. The owner gets the same
// checked ZIP every time, before any submission; another student, a teacher
// of the work and an unknown work get the same 404 (C-23); an owner's empty
// work is a checked export with no segments. Every token, id and text is
// invented (test-support/evidence-export).
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { messagesHr } from "../../../locales/index.ts";
import {
  DOMAIN,
  NOTICE,
  INSTITUTION,
  signedRecord,
  type SignedRecord,
} from "../../../test-support/evidence-export/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { EVIDENCE_EXPORT_FILES, verifyEvidenceExport } from "../../evidence/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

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

/**
 * The reads as PostgreSQL answers them under the web role: RLS shows each
 * session only its own packages, segments and receipts, so only OWNER sees
 * the work; the others are signed in and see nothing of it.
 */
function fakeDatabase(record: SignedRecord): WithActor {
  return (async (token, fn) => {
    const tx: ActorTransaction = {
      async query(sql, values) {
        let rows: Row[] = [];
        if (sql.includes("app.current_user_id()")) {
          const known = [OWNER, OTHER_STUDENT, TEACHER].includes(token ?? "");
          rows = [{ userId: known ? "2a7e9c41-8b5d-4f36-a1c2-3d4e5f6a7b8c" : null }];
        } else if (sql.includes("evidence.project")) {
          if (token === OWNER) rows = [{ assignmentId: "7c1e5b20-4d3a-4f68-9b71-2a3c4d5e6f70" }];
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
            rows = record.segmentHashes.map((segmentHash, i) => ({
              segmentHash,
              payload: record.receiptPayloadTexts[i],
              signature: record.receipts[i]!.signature,
            }));
          }
        } else if (sql.includes("FROM evidence.signing_key")) {
          if (token === OWNER) {
            // The columns as the open route's key read names them (open-work.ts).
            rows = record.keys.map((key) =>
              Object.fromEntries([
                ["key_id", key.keyId],
                ["key_version", key.keyVersion],
                ["evidence_domain_id", key.evidenceDomainId],
                ["purpose", key.purpose],
                ["algorithm", key.algorithm],
                ["key_base64url", key.keyBase64Url],
                ["valid_from", key.validFrom],
                ["valid_to", key.validTo],
                ["revoked_at", key.revokedAt],
              ]),
            );
          }
        } else if (sql.includes("app.my_submission_builds")) {
          rows = [
            {
              submissionId: "5b1c7a90-3f42-4e6d-9a18-0c2d4e6f8a10",
              citationStyle: "apa",
              printVersion: 3,
              apiVersion: "1.480.0",
              componentsSha256: "c".repeat(64),
              holds: true,
              release: "0123456789ab",
              profileId: "fpzg",
            },
          ];
        } else if (sql.includes("app.work_event_disputes")) {
          if (token !== OWNER) throw new Error("owner check must precede the dispute read");
          rows = [
            {
              id: "00000000-0000-4000-8000-0000000f0001",
              kind: "dispute",
              eventId: "pastes/0",
              text: "Ogledni prigovor.",
              createdAt: new Date("2026-12-09T09:15:42.517Z"),
            },
          ];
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

function storeOf(record: SignedRecord): InstitutionEvidencePayloadReader {
  const objects = new Map(record.segmentHashes.map((hash, i) => [hash, record.segments[i]!]));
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
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: [
      createEvidenceExportRouteFor(
        { withActor: withRefs(fakeDatabase(record)) },
        { payloads: storeOf(record) },
        NOTICE.serverVersion,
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
    expect(JSON.parse(new TextDecoder().decode(files.get(EVIDENCE_EXPORT_FILES.disputes)))).toEqual(
      {
        format: "ductura.event-disputes.v1",
        records: [
          {
            id: "00000000-0000-4000-8000-0000000f0001",
            kind: "dispute",
            eventId: "pastes/0",
            text: "Ogledni prigovor.",
            createdAt: "2026-12-09T09:15:00.000Z",
          },
        ],
      },
    );
    const labels = messagesHr.evidenceExport.versions;
    expect(notice).toContain(`${labels.server} ${NOTICE.serverVersion}`);
    expect(notice).toContain(`${labels.api} ${NOTICE.apiVersion}`);
    expect(notice).toContain(labels.unknownClient);
    const under = labels.submissions;
    expect(notice).toContain(
      `${under.submission} 5b1c7a90-3f42-4e6d-9a18-0c2d4e6f8a10; ${under.api} 1.480.0;`,
    );
    expect(notice).toContain(`${under.release} 0123456789ab; ${under.profile} fpzg`);
    // R-35: the nine answers in the words of the catalogue, with the counted gaps.
    const { quality } = messagesHr.evidenceExport;
    expect(notice).toContain(`${quality.title}\n${quality.attributable}\n`);
    expect(notice).toContain(`${quality.complete} ${quality.gaps} 0.\n`);
    expect(notice).toContain(`${quality.available}\n`);
    expect(notice).toContain("ductus-evidence-segment-v2 / ductus-edit-steps-v1 / standard-v1");
    expect(files.has(EVIDENCE_EXPORT_FILES.initialDocument)).toBe(false);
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
