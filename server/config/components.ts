// Written into the bundle by scripts/build/server.ts; absent when the sources run directly.
declare const ducturaComponentsSha256: string | undefined;

/**
 * R-189: the SHA-256 of the list of components this build was made from
 * (pnpm-lock.yaml), or null outside a build. Recorded with every submission.
 */
export const COMPONENTS_SHA256: string | null =
  typeof ducturaComponentsSha256 === "string" ? ducturaComponentsSha256 : null;
