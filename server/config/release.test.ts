import { describe, expect, it } from "vitest";

import { releaseOf } from "./index.ts";

const env = (pairs: [string, string][]) => Object.fromEntries(pairs);

describe("releaseOf", () => {
  it("takes tag, commit and build time as the build recorded them", () => {
    expect(
      releaseOf(
        env([
          ["RELEASE_TAG", "v1.2.3"],
          ["RELEASE_COMMIT", "0123456789abcdef0123456789abcdef01234567"],
          ["RELEASE_BUILT_AT", "2026-12-01T10:00:00.000Z"],
        ]),
      ),
    ).toEqual({
      tag: "v1.2.3",
      commit: "0123456789abcdef0123456789abcdef01234567",
      builtAt: "2026-12-01T10:00:00.000Z",
    });
  });

  it("gives null for what is missing", () => {
    expect(releaseOf({})).toEqual({ tag: null, commit: null, builtAt: null });
  });

  it("gives null for what is malformed, never the raw value", () => {
    const release = releaseOf(
      env([
        ["RELEASE_TAG", "v1 <script>"],
        ["RELEASE_COMMIT", "not-a-sha"],
        ["RELEASE_BUILT_AT", "2026-13-45T99:00:00.000Z"],
      ]),
    );
    expect(release).toEqual({ tag: null, commit: null, builtAt: null });
  });
});
