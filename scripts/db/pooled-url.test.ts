import { describe, expect, it } from "vitest";

import { databaseNamed } from "./databases.ts";
import { urlMismatch } from "./migrate-locked.ts";
import { isPooledUrl } from "./pooled-url.ts";

const HOST = "ep-izmisljen-123456.eu-central-1.aws.neon.tech";
const POOLED = HOST.replace(".", "-pooler.");

describe("isPooledUrl", () => {
  it.each([
    [`postgres://u:p@${POOLED}/ductura?sslmode=require`, true],
    [`postgres://u:p@${POOLED.toUpperCase()}/ductura`, true],
    ["postgres://u:p@127.0.0.1:6432/ductura", true],
    [`postgres://u:p@${HOST}/ductura?sslmode=require`, false],
    ["postgres://u-pooler:p@127.0.0.1:5432/x-pooler", false],
    ["postgres://u:p@db.x-pooler.invalid/ductura", false],
    ["not a url", false],
  ])("%s: %s", (url, pooled) => {
    expect(isPooledUrl(url)).toBe(pooled);
  });
});

describe("the migrations", () => {
  it("refuse a pooled address, without printing it, and take the direct one", () => {
    const main = databaseNamed("main");
    const url = (host: string) =>
      `postgres://vlasnik:tajna@${host}/ductura?sslmode=require&role=ductus_migrator`;
    const refusal = urlMismatch(url(POOLED), main);
    expect(refusal).toContain("pooled address");
    expect(refusal).not.toMatch(/tajna|neon/u);
    expect(urlMismatch(url(HOST), main)).toBeNull();
  });
});
