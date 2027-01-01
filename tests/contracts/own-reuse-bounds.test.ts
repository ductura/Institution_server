// ED-NOV-05-SRV: the contract states the bounds the comparison keeps. Contracts do
// not import the domain, so the two are compared here.
import { expect, it } from "vitest";

import * as contracts from "../../server/contracts/index.ts";
import * as domain from "../../server/domain/index.ts";

it("names in the contract the bounds the comparison of own works keeps", () => {
  const bounds = (from: typeof contracts | typeof domain) => [
    from.OWN_REUSE_MIN_WORDS,
    from.OWN_REUSE_MAX_WORDS,
    from.OWN_REUSE_MAX_PLACES,
  ];
  expect(bounds(contracts)).toEqual(bounds(domain));
});
