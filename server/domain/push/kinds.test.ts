import { describe, expect, it } from "vitest";

import { PUSH_CATEGORIES, pushCategoryOf, PUSH_ENABLED } from "./index.ts";

describe("PUSH_ENABLED", () => {
  it("is off until the owner turns it on", () => {
    expect(PUSH_ENABLED).toBe(false);
  });
});

describe("pushCategoryOf", () => {
  it("maps the four notification kinds", () => {
    expect(pushCategoryOf("returned_for_revision")).toBe("revision");
    expect(pushCategoryOf("revision_sent")).toBe("revision");
    expect(pushCategoryOf("deadline_reminder")).toBe("deadline");
    expect(pushCategoryOf("comment_posted")).toBe("mentor_comment");
  });

  it("returns undefined for everything else, also for prototype names", () => {
    for (const kind of ["", "unknown", "toString", "__proto__", "constructor", "REVISION_SENT"]) {
      expect(pushCategoryOf(kind)).toBeUndefined();
    }
  });

  it("only yields categories from the closed set", () => {
    expect(PUSH_CATEGORIES).toEqual(["revision", "deadline", "mentor_comment"]);
  });
});
