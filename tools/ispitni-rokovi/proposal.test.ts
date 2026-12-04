import { describe, expect, it } from "vitest";

import { buildProposal, diffProposals, sortTerms } from "./proposal.ts";
import type { SourceConfig, Term } from "./types.ts";

const t = (
  id: string,
  startsOn: string,
  endsOn: string,
  granularity: Term["granularity"] = "period",
): Term => ({
  faculty: "x",
  id,
  name: id,
  startsOn,
  endsOn,
  kind: "regular",
  granularity,
  sourceUrl: "https://x.test/",
});
const SOURCE: SourceConfig = {
  key: "x",
  name: "X",
  examPageUrl: "https://x.test/",
  academicCalendarUrl: "",
  extractor: "",
  limitations: ["l"],
};
const make = (terms: Term[]) =>
  buildProposal({
    source: SOURCE,
    academicYear: "2026/2027",
    verifiedOn: "2026-12-04",
    terms,
    registrationNotes: [],
  });

describe("proposal", () => {
  it("sorts by start, a period before its windows, then longer first", () => {
    expect(
      sortTerms([
        t("w", "2027-02-01", "2027-02-05", "written_window"),
        t("b", "2027-03-01", "2027-03-02"),
        t("p", "2027-02-01", "2027-02-26"),
      ]).map((x) => x.id),
    ).toEqual(["p", "w", "b"]);
  });

  it("has the proposal shape and omits an empty calendar URL", () => {
    const p = make([t("a", "2027-02-01", "2027-02-02")]);
    expect(p).toMatchObject({
      schema: "ductura-local-calendar-proposal/1",
      timezone: "Europe/Zagreb",
      demoOnly: true,
      notApiPayload: true,
    });
    expect(p.faculties).toEqual([{ key: "x", name: "X", sourceUrl: "https://x.test/" }]);
  });

  it("reports added, removed and changed terms against the previous run", () => {
    const before = make([t("a", "2027-02-01", "2027-02-02"), t("b", "2027-03-01", "2027-03-02")]);
    const after = make([t("a", "2027-02-01", "2027-02-03"), t("c", "2027-04-01", "2027-04-02")]);
    expect(diffProposals(before, after)).toEqual({
      firstRun: false,
      added: ["c"],
      removed: ["b"],
      changed: [{ id: "a", field: "endsOn", before: "2027-02-02", after: "2027-02-03" }],
    });
    expect(diffProposals(null, after)).toMatchObject({ firstRun: true, added: ["a", "c"] });
  });
});
