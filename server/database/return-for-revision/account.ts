// The account behind a session, for the bounds of the kept answers of the teacher's bulk actions
// (server/http/return-for-revision/bulk.ts). It gives no right and reads nothing but the id.
import type { WithActor } from "../index.ts";

export function createAccountOf(withActor: WithActor) {
  return async (token: string): Promise<string> => {
    const { rows } = await withActor(token, (tx) =>
      tx.query('SELECT app.current_user_id()::text AS "userId"'),
    );
    const userId: unknown = rows[0]?.userId;
    if (typeof userId !== "string") throw new Error("the session has no account");
    return userId;
  };
}
