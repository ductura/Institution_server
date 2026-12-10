/**
 * The release of the build as the environment the image was built with
 * records it (RELEASE_TAG, RELEASE_COMMIT, RELEASE_BUILT_AT; NF-O-VERZIJA-SRV).
 * A value that is missing or not in the shape of the contract is null, never
 * an error and never the raw text. Only the operator's status carries it.
 */
type Env = Readonly<Record<string, string | undefined>>;

export function releaseOf(env: Env): {
  tag: string | null;
  commit: string | null;
  builtAt: string | null;
} {
  const pick = (name: string, pattern: RegExp): string | null => {
    const value = env[name];
    return value !== undefined && pattern.test(value) ? value : null;
  };
  const builtAt = pick("RELEASE_BUILT_AT", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
  return {
    tag: pick("RELEASE_TAG", /^[A-Za-z0-9._-]{1,64}$/u),
    commit: pick("RELEASE_COMMIT", /^[0-9a-f]{7,40}$/u),
    builtAt: builtAt !== null && !Number.isNaN(Date.parse(builtAt)) ? builtAt : null,
  };
}
