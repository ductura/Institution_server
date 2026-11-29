import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DATABASE_URL_VARIABLES, foreignDatabaseUrls } from "../db/loopback-database-url.ts";
import config from "../../vitest.config.ts";

// F-019: the integration project refuses to start against a database that is
// not this machine's. Hosts and passwords are invented.
const LOCAL = "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";

describe("integration setup", () => {
  it("is a setup file of the database project", () => {
    const projects = (config.test?.projects ?? []) as {
      test?: { name?: string; setupFiles?: string[] };
    }[];
    const integration = projects.find((project) => project.test?.name === "database");
    expect(integration?.test?.setupFiles).toContain("tests/db/setup.ts");
  });

  it("is the setup file that refuses a foreign URL, through the helper tested here", () => {
    const setup = readFileSync(new URL("../db/setup.ts", import.meta.url), "utf8");
    expect(setup).toMatch(/import \{ foreignDatabaseUrls \} from "\.\/loopback-database-url\.ts";/);
    expect(setup).toMatch(/foreignDatabaseUrls\(process\.env\)/);
    expect(setup).toMatch(/throw new Error\(/);
  });

  it("accepts unset and local URLs", () => {
    expect(foreignDatabaseUrls({})).toEqual([]);
    expect(
      foreignDatabaseUrls(Object.fromEntries(DATABASE_URL_VARIABLES.map((name) => [name, LOCAL]))),
    ).toEqual([]);
  });

  it("names every variable that points elsewhere", () => {
    expect(
      foreignDatabaseUrls({
        DATABASE_URL: "postgres://u:p@db.remote.example:5432/ductura",
        APP_DATABASE_URL: LOCAL,
        AUTH_DATABASE_URL: `${LOCAL}?host=db.remote.example`,
      }),
    ).toEqual(["DATABASE_URL", "AUTH_DATABASE_URL"]);
    expect(
      foreignDatabaseUrls({ APP_DATABASE_URL: "postgres://u:p@127.0.0.1:6543/ductura" }),
    ).toEqual(["APP_DATABASE_URL"]);
    expect(foreignDatabaseUrls({ DATABASE_URL: "" })).toEqual(["DATABASE_URL"]);
  });
});
