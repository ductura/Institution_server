// SRV-PUSH: the feature switch of Web Push (README.md).

/**
 * The feature switch. Off until the owner turns it on with a PR, once the
 * VAPID keys are in the environment (Ductus CLAUDE.md §6 secrets stay with the
 * owner). While off, every push route answers 503 push_disabled and
 * push.status.get says enabled false, so the web hides the opt-in.
 */
export const PUSH_ENABLED = false;
