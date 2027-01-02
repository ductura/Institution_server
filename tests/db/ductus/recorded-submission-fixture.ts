import { randomUUID } from "node:crypto";

import type pg from "pg";
import { expect } from "vitest";

import type { WithActor } from "../../../server/database/with-actor.ts";

type SubmissionFixture = {
  institutionId: string;
  assignmentId: string;
  projectId: string;
  documentId: string;
  principalId: string;
  revision: number;
  contentHash: string;
  attempt?: number;
};

/** The test supplies a saved checkpoint and a request, then records it via the owner RPC. */
export async function recordFixtureSubmission(
  admin: pg.Pool,
  withActor: WithActor,
  token: string,
  work: SubmissionFixture,
): Promise<void> {
  const requestId = randomUUID();
  await admin.query(
    `INSERT INTO evidence.submission_request (id, institution_id, assignment_id, assignment_version,
       project_id, document_id, principal_id, revision, content_hash, requested_at, attempt)
     VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, now(), $9)`,
    [
      requestId,
      work.institutionId,
      work.assignmentId,
      work.projectId,
      work.documentId,
      work.principalId,
      work.revision,
      work.contentHash,
      work.attempt ?? 1,
    ],
  );
  const recorded = await withActor(
    token,
    async (tx) =>
      (
        await tx.query<{ outcome: string }>("SELECT outcome FROM app.record_submission($1, $2)", [
          requestId,
          work.contentHash,
        ])
      ).rows[0],
  );
  expect(recorded?.outcome).toBe("recorded");
}

export async function removeFixtureSubmission(admin: pg.Pool, documentId: string): Promise<void> {
  await admin.query(
    "DELETE FROM evidence.submission_request_contents WHERE request_id IN (SELECT id FROM evidence.submission_request WHERE document_id = $1)",
    [documentId],
  );
  await admin.query("DELETE FROM evidence.submission_return WHERE document_id = $1", [documentId]);
  await admin.query(
    "DELETE FROM evidence.submission WHERE submission_request_id IN (SELECT id FROM evidence.submission_request WHERE document_id = $1)",
    [documentId],
  );
  await admin.query("DELETE FROM evidence.submission_request WHERE document_id = $1", [documentId]);
}
