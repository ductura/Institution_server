// SRV-0910, P-1 rule 4: the composition answer holds only the closed list of
// kinds and their shares: no key, no speed, no derived measure. NF-NAS-6-SRV
// adds the characters and changes per kind and their basis. All values are
// invented.
import { describe, expect, it } from "vitest";

import { ROUTES } from "../../contracts/index.ts";

describe("origin composition contract", () => {
  const route = ROUTES.find((candidate) => candidate.id === "work.origin-composition.get")!;
  const body = route.responses[0]!.body!;

  it("has the parts and their basis, each part a closed kind, a share and two counts", () => {
    const shape = body as unknown as {
      properties: {
        parts: { items: { properties: object } };
        basis: { properties: object };
      };
    };
    expect(Object.keys(shape.properties)).toEqual(["parts", "basis"]);
    // NF-NAS-6-SRV: absolute counts beside the share, and the basis they sum to.
    expect(Object.keys(shape.properties.parts.items.properties)).toEqual([
      "kind",
      "percent",
      "characters",
      "changes",
    ]);
    expect(Object.keys(shape.properties.basis.properties)).toEqual(["characters", "changes"]);
    const text = JSON.stringify(body);
    // No share of "the assistant" summed across kinds (D-260), no authorship rating.
    expect(text).not.toMatch(/assistantPercent|aiPercent|author|score|rank/i);
    expect(text).not.toMatch(
      /keycode|keystroke|\bkeys?\b|speed|wpm|average|median|velocity|profile|stddev|variance/i,
    );
    for (const kind of [
      "typed",
      "assistant_inserted",
      "assistant_match",
      "imported_file",
      "pasted_known",
      "pasted_unknown",
    ]) {
      expect(text).toContain(`"const":"${kind}"`);
    }
  });

  it("gives the ranges the same closed kinds and nothing about typing", () => {
    const segments = ROUTES.find((candidate) => candidate.id === "work.origin-segments.get")!;
    const answer = segments.responses[0]!.body! as unknown as {
      properties: {
        segments: { items: { properties: object } };
        lektaEdits: { items: { properties: object } };
      };
    };
    // PODRIJETLO-LEKTA-SRV: the Lekta changes of the revision, their range and the text replaced.
    expect(Object.keys(answer.properties)).toEqual(["revision", "segments", "lektaEdits"]);
    expect(Object.keys(answer.properties.lektaEdits.items.properties)).toEqual([
      "blockId",
      "start",
      "end",
      "before",
    ]);
    expect(Object.keys(answer.properties.segments.items.properties)).toEqual([
      "blockId",
      "start",
      "end",
      "kind",
      "segmentRef",
      // ORIG-VRSTA-SRV: only true, never a seventh kind.
      "unknownInput",
      // ED-POB-37: only for a range of a note of the block.
      "note",
    ]);
    const text = JSON.stringify(answer);
    expect(text).not.toContain("unknown_input");
    expect(text).not.toMatch(
      /keycode|keystroke|\bkeys?\b|speed|wpm|average|median|velocity|profile|stddev|variance|author/i,
    );
    expect(text).toContain(`"const":"pasted_unknown"`);
  });

  // ORIG-UPIS, OU-1a (Ductus#2106).
  it("gives the shares of a revision the seven kinds, their coverage and no judgement", () => {
    const shares = ROUTES.find((candidate) => candidate.id === "work.origin-shares.get")!;
    const answer = shares.responses[0]!.body! as unknown as {
      properties: { parts: { items: { properties: object } } };
    };
    expect(Object.keys(answer.properties)).toEqual([
      "shownRevision",
      "revision",
      "state",
      "basisCharacters",
      "textCharacters",
      "parts",
      "comparedWithSignedRecord",
      // ED-POB-37: how the text was counted.
      "countVersion",
    ]);
    expect(Object.keys(answer.properties.parts.items.properties)).toEqual([
      "kind",
      "percent",
      "characters",
    ]);
    const text = JSON.stringify(answer);
    expect(text).not.toMatch(/assistantPercent|aiPercent|author|score|rank|threshold|flag/i);
    expect(text).not.toMatch(
      /keycode|keystroke|\bkeys?\b|speed|wpm|average|median|velocity|profile|stddev|variance/i,
    );
  });
});
