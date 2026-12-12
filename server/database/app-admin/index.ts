// APP-ADMIN-PRIJAVA (Ductus#2071): the application administrator's own check
// (migration 20261223250000_app_admin_login.sql, app.my_app_admin()). Whether
// the caller is one is the database's; this adapter only maps the answer and
// the refusals: ZD401 is "unauthenticated", ZD403 "forbidden". Anything else,
// or a row outside its class, is thrown, so the route answers 503.
import type { WithActor } from "../index.ts";

export type AppAdminAnswer =
  | { readonly ok: true; readonly since: Date }
  | { readonly ok: false; readonly reason: "unauthenticated" | "forbidden" };

export type AppAdminReader = (token: string) => Promise<AppAdminAnswer>;

const SQL = "SELECT since FROM app.my_app_admin()";

function codeOf(error: unknown): unknown {
  try {
    return error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
  } catch {
    return undefined;
  }
}

export function createAppAdminReader(withActor: WithActor): AppAdminReader {
  return async (token) => {
    let rows: readonly Record<string, unknown>[];
    try {
      ({ rows } = await withActor(token, (tx) => tx.query<Record<string, unknown>>(SQL, [])));
    } catch (error) {
      const code = codeOf(error);
      if (code === "ZD401") return { ok: false, reason: "unauthenticated" };
      if (code === "ZD403") return { ok: false, reason: "forbidden" };
      throw error;
    }
    const since = rows.length === 1 ? rows[0]!.since : undefined;
    if (!(since instanceof Date) || Number.isNaN(since.getTime())) {
      throw new Error("app.my_app_admin() answered outside its class");
    }
    return { ok: true, since };
  };
}
