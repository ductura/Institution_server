// DAN-814 (Ductus#1836 c.6908215789): server/traffic may not import
// server/domain, so the defaults and bounds of the rate limit are held equal to
// the settings catalogue here (N14). A cross-area test, as
// settings-catalogue.test.ts.
import { describe, expect, it } from "vitest";

import { SETTINGS_CATALOGUE } from "../../server/domain/index.ts";
import { createLiveRateLimits } from "../../server/http/index.ts";
import {
  checkRateLimits,
  DEFAULT_RATE_LIMITS,
  minSettingOf,
  RATE_LIMIT_CLASSES,
} from "../../server/traffic/index.ts";

const entry = (key: string) => SETTINGS_CATALOGUE.find((definition) => definition.key === key);

describe("rate limit and settings catalogue", () => {
  it("every limit has a network_security integer key whose default is the limiter's", () => {
    const keys: string[] = [];
    for (const name of RATE_LIMIT_CLASSES) {
      const own = DEFAULT_RATE_LIMITS[name];
      const pairs: [string, number | null][] = [
        ["per_ip", own.perIp],
        ["per_account", own.perAccount],
      ];
      for (const [kind, value] of pairs) {
        const key = `network.rate_limit_${name}_${kind}`;
        if (value === null) {
          expect(entry(key), key).toBeUndefined();
          continue;
        }
        keys.push(key);
        expect(entry(key), key).toEqual({
          key,
          levels: ["network_security"],
          kind: "integer",
          default: value,
          min: minSettingOf(value),
          max: 100_000,
        });
      }
    }
    const inCatalogue = SETTINGS_CATALOGUE.filter((d) => d.key.startsWith("network.rate_limit_"));
    expect(inCatalogue.map((d) => d.key).sort()).toEqual(keys.sort());
  });

  // ARH-S5g: a key the server does not read would be a setting without effect.
  it("every catalogue key changes exactly its own limit", async () => {
    const keys = SETTINGS_CATALOGUE.map((d) => d.key).filter((key) =>
      key.startsWith("network.rate_limit_"),
    );
    expect(keys).toHaveLength(7);
    for (const key of keys) {
      const live = createLiveRateLimits({}, DEFAULT_RATE_LIMITS);
      live.start(async () => new Map([[key, 777]]));
      await new Promise((resolve) => setImmediate(resolve));
      live.stop();
      const changed = RATE_LIMIT_CLASSES.flatMap((name) => [
        ...(live.current()[name].perIp === 777 ? [`network.rate_limit_${name}_per_ip`] : []),
        ...(live.current()[name].perAccount === 777
          ? [`network.rate_limit_${name}_per_account`]
          : []),
      ]);
      expect(changed).toEqual([key]);
    }
  });

  it("the catalogue's hard limits are the limiter's", () => {
    const at = (perIp: number) =>
      checkRateLimits({ ...DEFAULT_RATE_LIMITS, default: { perIp, perAccount: 300 } });
    expect(at(1)).not.toBeNull();
    expect(at(100_000)).not.toBeNull();
    expect(at(0)).toBeNull();
    expect(at(100_001)).toBeNull();
  });
});
