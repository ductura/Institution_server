import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type ExchangeLane = "audio" | "portfolio" | "private" | "mentors";
type Refused = {
  status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};
type Result = { status: "ok"; body: unknown } | Refused;

// The session supplies the actor. Only the RPC projects the visible rows and
// candidates, checks the relationship and compares revisions on a change.
const READ = "SELECT collaboration.get_studio_exchange($1, $2) AS feed";
const WRITE = "SELECT true AS saved FROM collaboration.write_studio_exchange($1, $2, $3)";

function refused(error: unknown): Refused {
  try {
    if (error && typeof error === "object" && "code" in error) {
      switch (error.code) {
        case "ZD401":
          return { status: "unauthenticated" };
        case "ZD403":
          return { status: "not_found" };
        case "ZD409":
          return { status: "conflict" };
        case "ZD422":
          return { status: "invalid" };
      }
    }
  } catch {
    // Never pass on database messages, even from an unreadable error.
  }
  return { status: "unavailable" };
}

export function createStudioExchange(withActor: WithActor) {
  async function run(
    token: string,
    documentId: string,
    lane: ExchangeLane,
    command?: object,
  ): Promise<Result> {
    try {
      return await withWork(withActor, token, documentId, async (tx, { id }): Promise<Result> => {
        const { rows } = await tx.query<Record<string, unknown>>(
          command ? WRITE : READ,
          command ? [id, lane, JSON.stringify(command)] : [id, lane],
        );
        const row = rows[0];
        if (rows.length !== 1 || !row) throw new Error("Missing exchange result");
        if (command) {
          if (row.saved !== true) throw new Error("Missing exchange confirmation");
          return { status: "ok", body: { saved: true } };
        }
        if (typeof row.feed !== "string") throw new Error("Missing exchange feed");
        const body: unknown = JSON.parse(row.feed);
        return { status: "ok", body };
      });
    } catch (error) {
      return refused(error);
    }
  }
  return {
    get: (token: string, documentId: string, lane: ExchangeLane) => run(token, documentId, lane),
    write: (token: string, documentId: string, lane: ExchangeLane, command: object) =>
      run(token, documentId, lane, command),
  };
}
