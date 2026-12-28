// RAZ-4-ULOGE-UGOVOR-SRV: the roles and the model version of the contract fit
// the role model of the server. A cross-area test (docs/server-map.md §2):
// server/contracts may not import server/text-analysis.
import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { expect, it } from "vitest";

import { ROUTES } from "../../server/contracts/index.ts";
import { ROLE_LABELS, ROLE_MODEL_V1 } from "../../server/text-analysis/model/index.ts";

type RoleUnion = { anyOf: { const: string }[] };
const body = ROUTES.find((route) => route.id === "work.sentence-roles.get")!.responses[0]!
  .body as TSchema & {
  properties: {
    modelVersion: TSchema;
    sentences: { items: { properties: { role: RoleUnion } } };
  };
};

// The code of each label, by meaning; the order of the contract is the order of the labels.
const CODE_OF: ReadonlyMap<string, string> = new Map([
  ["teza", "thesis"],
  ["definicija", "definition"],
  ["metoda", "method"],
  ["rezultat", "result"],
  ["tvrdnja_s_izvorom", "claim_with_source"],
  ["tvrdnja_bez_izvora", "claim_without_source"],
  ["ogranicenje", "limitation"],
  ["zakljucak", "conclusion"],
  ["ostalo", "other"],
]);

it("has one role for each label of the model, in the order of the labels", () => {
  const roles = body.properties.sentences.items.properties.role.anyOf.map((r) => r.const);
  expect(roles).toEqual(ROLE_LABELS.map((label) => CODE_OF.get(label)));
});

it("takes the version of the model", () => {
  expect(Value.Check(body.properties.modelVersion, ROLE_MODEL_V1.version)).toBe(true);
});
