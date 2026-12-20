// Only the RPCs decide the relationship. A closed result is returned to the
// HTTP route. Never forward a database message, a ZIP, or its extracted content.
import type { WithActor } from "../index.ts";

export function createStudioImports(withActor: WithActor) {
  async function run(
    token: string,
    sql: string,
    params: string[],
    valid: (result: unknown) => boolean,
  ) {
    try {
      return await withActor(token, async (tx) => {
        const { rows } = await tx.query<{ receipt: unknown }>(sql, params);
        if (rows.length !== 1) throw new TypeError();
        const value = rows[0]!.receipt;
        if (value === null) return { status: "not_found" } as const;
        if (value === "not_allowed") return { status: "not_allowed" } as const;
        if (!valid(value)) throw new TypeError();
        return { status: "ok", value } as const;
      });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : null;
      if (code === "ZD401") return { status: "unauthenticated" } as const;
      if (code === "ZD403") return { status: "not_found" } as const;
      if (code === "ZD422") return { status: "invalid" } as const;
      return { status: "unavailable" } as const;
    }
  }
  return {
    confirm(
      token: string,
      documentId: string,
      metadata: string,
      valid: (value: unknown) => boolean,
    ) {
      return run(
        token,
        "SELECT collaboration.confirm_studio_import($1,$2::jsonb) AS receipt",
        [documentId, metadata],
        valid,
      );
    },
    read(token: string, documentId: string, blockId: string, valid: (value: unknown) => boolean) {
      return run(
        token,
        "SELECT collaboration.read_studio_import($1,$2) AS receipt",
        [documentId, blockId],
        valid,
      );
    },
  };
}
