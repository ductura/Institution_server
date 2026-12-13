// Web Push on the dev fake server (SRV-PUSH): push is on in the fake, so the
// web can build its notification settings. The public key is an invented
// P-256 point (no private key exists, nothing is ever sent), and each
// account's subscriptions and switches are kept in memory as long as the fake
// runs. As on the server, a subscription belongs to the browser's endpoint:
// the newest of an account stay (at most ten) and withdrawing one is always 204.
import type { Handlers } from "./server.ts";

/** The invented public VAPID key of the fake (base64url, an uncompressed P-256 point). */
export const FAKE_PUSH_PUBLIC_KEY =
  "BHEyhLl1clgGFH8DRHDosfCQpqcsfy5JH_tSH9qSAV8IRd9vW9NYTSBQjOa9gNhvtcnR85LlXNcnOzfaiAWlNUI";

const SUBSCRIPTIONS_MAX = 10;

type Switches = { revision: boolean; deadline: boolean; mentorComment: boolean };

/** The endpoints each account has subscribed, oldest first. */
const SUBSCRIPTIONS = new WeakMap<object, string[]>();

/** The switches each account has saved; all on until set. */
const PREFERENCES = new WeakMap<object, Switches>();

export const PUSH_HANDLERS: Handlers = {
  "push.status.get": ({ account }) =>
    account === null
      ? { error: "unauthorized" }
      : { status: 200, body: { enabled: true, applicationServerKey: FAKE_PUSH_PUBLIC_KEY } },
  "push.subscription.put": ({ account, body }) => {
    if (account === null) return { error: "unauthorized" };
    const kept = (SUBSCRIPTIONS.get(account) ?? []).filter(
      (endpoint) => endpoint !== body.endpoint,
    );
    kept.push(body.endpoint);
    SUBSCRIPTIONS.set(account, kept.slice(-SUBSCRIPTIONS_MAX));
    return { status: 204 };
  },
  "push.subscription.delete": ({ account, body }) => {
    if (account === null) return { error: "unauthorized" };
    SUBSCRIPTIONS.set(
      account,
      (SUBSCRIPTIONS.get(account) ?? []).filter((endpoint) => endpoint !== body.endpoint),
    );
    return { status: 204 };
  },
  "push.preferences.get": ({ account }) =>
    account === null
      ? { error: "unauthorized" }
      : {
          status: 200,
          body: {
            ...(PREFERENCES.get(account) ?? {
              revision: true,
              deadline: true,
              mentorComment: true,
            }),
          },
        },
  "push.preferences.put": ({ account, body }) => {
    if (account === null) return { error: "unauthorized" };
    const saved = {
      revision: body.revision,
      deadline: body.deadline,
      mentorComment: body.mentorComment,
    };
    PREFERENCES.set(account, saved);
    return { status: 200, body: { ...saved } };
  },
};

/** The endpoints an account has subscribed in the fake (for tests). */
export function fakePushEndpoints(account: object): readonly string[] {
  return [...(SUBSCRIPTIONS.get(account) ?? [])];
}
