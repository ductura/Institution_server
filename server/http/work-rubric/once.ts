// ARH-C1: one teacher's action, computed once per requestKey. The kept answer belongs to the
// session, the route and the key (the replay cache of return-for-revision); the same key with
// another body is a conflict. A kept answer is not proof that the caller may still read it, so
// the route asks the database again before it sends one (kept: true).
import { createHash } from "node:crypto";

import { createReplayCache } from "../return-for-revision/index.ts";

export type OnceRequest = {
  readonly token: string;
  readonly contractId: string;
  /** Without a key nothing is kept and every request is computed. */
  readonly requestKey: string | undefined;
  /** The work, the criterion and every sent field, in a fixed order. */
  readonly sent: readonly unknown[];
};

export type OnceAnswer<Result> = { readonly result: Result; readonly kept: boolean };

export type Once<Result> = (
  request: OnceRequest,
  compute: () => Promise<Result>,
) => Promise<OnceAnswer<Result> | "conflict">;

/** succeeded: the results worth keeping; any other is forgotten, so a retry computes again. */
export function createOnce<Result>(succeeded: (result: Result) => boolean): Once<Result> {
  const replays = createReplayCache<{ readonly status: number; readonly result: Result }>();
  return async ({ token, contractId, requestKey, sent }, compute) => {
    if (requestKey === undefined) return { result: await compute(), kept: false };
    let kept = true;
    const session = createHash("sha256").update(token).digest("hex");
    const answer = await replays.run(
      [session, contractId, requestKey].join(" "),
      JSON.stringify(sent),
      async () => {
        kept = false;
        const result = await compute();
        return { status: succeeded(result) ? 200 : 409, result };
      },
    );
    return answer === "conflict" ? "conflict" : { result: answer.result, kept };
  };
}
