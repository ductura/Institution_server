// Long work done in small steps. A step gives nothing; it is a place where the one who runs the
// work may stop for a moment and let other requests go on.

export type Steps<T = void> = Generator<void, T, void>;

/** The result of the work, done at once. */
export function finish<T>(steps: Steps<T>): T {
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}
