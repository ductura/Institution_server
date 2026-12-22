import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

type Refused = {
  status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};
type Result = { status: "ok"; body: unknown } | Refused;

// The session supplies the actor. Only the RPC decides the caller's side,
// keeps the other answer sealed until the caller has committed its own and
// refuses a second commit.
const READ = "SELECT collaboration.list_studio_assessments($1) AS feed";
const WRITE = "SELECT true AS saved FROM collaboration.write_studio_assessment($1, $2)";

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

export function createStudioAssessments(withActor: WithActor) {
  async function run(token: string, documentId: string, command?: object): Promise<Result> {
    try {
      return await withWork(withActor, token, documentId, async (tx, { id }): Promise<Result> => {
        const { rows } = await tx.query<Record<string, unknown>>(
          command ? WRITE : READ,
          command ? [id, JSON.stringify(command)] : [id],
        );
        const row = rows[0];
        if (rows.length !== 1 || !row) throw new Error("Missing assessment result");
        if (command) {
          if (row.saved !== true) throw new Error("Missing assessment confirmation");
          return { status: "ok", body: { saved: true } };
        }
        if (typeof row.feed !== "string") throw new Error("Missing assessment feed");
        const body: unknown = JSON.parse(row.feed);
        return { status: "ok", body };
      });
    } catch (error) {
      return refused(error);
    }
  }
  return {
    list: (token: string, documentId: string) => run(token, documentId),
    write: (token: string, documentId: string, command: object) => run(token, documentId, command),
  };
}
