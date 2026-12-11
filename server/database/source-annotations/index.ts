import { checkSourceAnnotationInput } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

type Operation = "GET" | "POST" | "PATCH" | "DELETE";

/**
 * SRV-PDF-CITAC: the student's annotations on the PDF of one source
 * (institution.source_annotations, db/main/migrations/20261222220000). The
 * database decides who reads and writes (only the student of the work); every
 * refusal, also an unknown document, source or annotation, is 404. The input
 * of POST and PATCH is checked here first (server/domain/source-annotations):
 * an invalid one is 422 without a query.
 */
export function createSourceAnnotations(withActor: WithActor) {
  return async (
    token: string,
    documentId: string,
    sourceId: string,
    operation: Operation,
    annotationId: string | null,
    fields: Readonly<Record<string, unknown>> | null,
    acceptsResult: (result: unknown) => boolean,
  ) => {
    if (operation === "POST" || operation === "PATCH") {
      if (!checkSourceAnnotationInput(operation, fields).ok)
        return { status: 422, code: "invalid_input" } as const;
    }
    try {
      return await withActor(token, async (tx) => {
        const { rows } = await tx.query<{ result: unknown }>(
          "SELECT institution.source_annotations($1::text, $2::uuid, $3::text, $4::uuid, $5::jsonb) AS result",
          [
            documentId,
            sourceId,
            operation,
            annotationId,
            fields === null ? null : JSON.stringify(fields),
          ],
        );
        const result = rows[0]?.result;
        if (rows.length !== 1 || !acceptsResult(result))
          throw new Error("invalid source annotation result");
        return { status: 200, result } as const;
      });
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (code === "ZD401") return { status: 401, code: "unauthorized" } as const;
      if (code === "ZD403") return { status: 404, code: "not_found" } as const;
      if (code === "ZD422") return { status: 422, code: "invalid_input" } as const;
      throw error;
    }
  };
}
