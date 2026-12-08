// SRV-1111, P-1 rule 12: the comparison answers one of three words per kind that
// has a threshold, no ranking. NF-NAS-6-SRV (Daniel 8 Dec 2026): beside the
// word, exactly two numbers, the share measured (X) and the threshold (Y), and
// nothing else numeric. All values are invented.
import { describe, expect, it } from "vitest";

import { ROUTES } from "../../contracts/index.ts";

describe("work thresholds contract", () => {
  const route = ROUTES.find((candidate) => candidate.id === "work.origin-thresholds.get")!;
  const text = JSON.stringify(route.responses[0]!.body);

  it("holds a kind, one of three words, X and Y, and nothing else numeric", () => {
    for (const word of ["in_line", "for_review", "exceeded"]) {
      expect(text).toContain(`"const":"${word}"`);
    }
    const entry = (
      route.responses[0]!.body as unknown as {
        properties: { comparison: { items: { properties: object } } };
      }
    ).properties.comparison.items.properties;
    expect(Object.keys(entry).sort()).toEqual(
      ["measuredPercent", "origin", "state", "thresholdPercent"].sort(),
    );
    // Exactly the two percents are numbers; no count, score or rank.
    expect(text.match(/"type":"(?:number|integer)"/g)).toHaveLength(2);
    expect(text).not.toMatch(/share|score|rank|average|"characters"|"changes"/i);
    expect(text).not.toMatch(/suspect|plagiar|cheat|fraud|guilty/i);
  });

  it("has no default thresholds: the faculty's list starts empty", () => {
    const read = ROUTES.find((candidate) => candidate.id === "institution.origin-thresholds.get")!;
    expect(JSON.stringify(read.responses[0]!.body)).not.toContain('"default"');
    expect(read.summary).toContain("empty list while the faculty has written none");
  });
});
