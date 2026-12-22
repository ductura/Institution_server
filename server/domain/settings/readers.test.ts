// ARH-S5h: every key of the settings catalogue says who acts on it. A key that
// nobody reads can be saved without any effect, so a new key without a marker
// must not pass unnoticed. What this cannot prove: that the named file is ever
// started (server/backup/scheduler.ts names two keys and nothing starts it), so
// a review checks that by hand.
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { SETTING_READERS, SETTINGS_CATALOGUE } from "./index.ts";

/** The key as a whole quoted text, or built from a template that starts with its section. */
function namesKey(source: string, key: string): boolean {
  if (['"', "'", "`"].some((quote) => source.includes(`${quote}${key}${quote}`))) return true;
  return [...source.matchAll(/`([a-z0-9_.]+)\$\{/g)].some(
    ([, start = ""]) => start.includes(".") && key.startsWith(start),
  );
}

/** What is wrong with the marker of a key, or undefined. */
function problemOf(key: string, reader: unknown): string | undefined {
  const { by, at } = (reader ?? {}) as { by?: unknown; at?: unknown };
  if (by === "client" || by === "none") return undefined;
  if (by !== "server" || typeof at !== "string") return "no marker";
  if (!/^(server|db)\/.+\.(ts|sql)$/.test(at) || /\.test\.ts$/.test(at)) return "not a source file";
  if (at.startsWith("server/domain/settings/")) return "the catalogue is not a reader";
  if (!existsSync(at)) return "no such file";
  return namesKey(readFileSync(at, "utf8"), key) ? undefined : "the file does not name the key";
}

describe("readers of the settings catalogue", () => {
  it("every key is read by the server, by the client, or marked as not in use", () => {
    const problems = SETTINGS_CATALOGUE.flatMap(({ key }) => {
      const problem = problemOf(key, SETTING_READERS.get(key));
      return problem === undefined ? [] : [`${key}: ${problem}`];
    });
    expect(problems).toEqual([]);
    expect(SETTING_READERS.size).toBe(SETTINGS_CATALOGUE.length);
  });

  it("the check itself refuses a missing, invented or wrong marker", () => {
    const at = "server/database/notifications/index.ts";
    expect(problemOf("notifications.digest", { by: "server", at })).toBeUndefined();
    expect(problemOf("notifications.digest", undefined)).toBe("no marker");
    expect(problemOf("notifications.digest", { by: "someone" })).toBe("no marker");
    expect(problemOf("notifications.digest", { by: "server" })).toBe("no marker");
    expect(problemOf("privacy.show_presence", { by: "server", at })).toBe(
      "the file does not name the key",
    );
    expect(problemOf("notifications.digest", { by: "server", at: "server/none.ts" })).toBe(
      "no such file",
    );
    expect(
      problemOf("notifications.digest", {
        by: "server",
        at: "server/domain/settings/catalogue.ts",
      }),
    ).toBe("the catalogue is not a reader");
  });

  it("a key counts as named whole or by a template of its section, not by a part of it", () => {
    const template = "const key = `network.rate_limit_${name}`;";
    expect(namesKey(template, "network.rate_limit_login_per_ip")).toBe(true);
    expect(namesKey(template, "network.session_idle_minutes")).toBe(false);
    expect(namesKey("`${level}.enabled`", "backup.enabled")).toBe(false);
    expect(namesKey("key = 'notifications.digest_hour'", "notifications.digest")).toBe(false);
  });

  it("backup and privacy keys are honestly not in use", () => {
    for (const key of [
      "backup.enabled",
      "backup.interval_hours",
      "backup.copies",
      "privacy.show_presence",
      "privacy.photo_visibility",
    ]) {
      expect(SETTING_READERS.get(key), key).toEqual({ by: "none" });
    }
  });

  it("the line width and the reading speed of the editor are applied by the client", () => {
    for (const key of ["editor.line_width", "editor.reading_rate"]) {
      expect(SETTING_READERS.get(key), key).toEqual({ by: "client" });
    }
  });

  it("every request limit is read by the live limits of the server", () => {
    const limits = SETTINGS_CATALOGUE.filter(({ key }) => key.startsWith("network.rate_limit_"));
    expect(limits).toHaveLength(7);
    for (const { key } of limits) {
      expect(SETTING_READERS.get(key), key).toEqual({
        by: "server",
        at: "server/http/rate-limit/live-limits.ts",
      });
    }
  });

  it("the published catalogue does not carry the marker", () => {
    expect(SETTINGS_CATALOGUE.filter((definition) => "reader" in definition)).toEqual([]);
  });
});
