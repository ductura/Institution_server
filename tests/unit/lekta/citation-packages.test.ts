import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { JSON_IMPORTS } from "../../../scripts/lint-rules/index.ts";
import {
  citationPackageOf,
  LEKTA_CITATION_PACKAGE_IDS,
} from "../../../server/domain/lekta/index.ts";

const directory = fileURLToPath(
  new URL("../../../server/domain/lekta/paketi/citati", import.meta.url),
);

describe("the citation packages (FAK-4-SRV)", () => {
  it("holds every package in paketi/citati", () => {
    const files = readdirSync(directory).map((name) => name.replace(/\.json$/u, ""));
    expect([...LEKTA_CITATION_PACKAGE_IDS].sort()).toEqual(files.sort());
  });

  it("lets the module import exactly these files (JSON_IMPORTS)", () => {
    const listed = JSON_IMPORTS["server/domain/lekta/citation-packages.ts"];
    expect(Array.isArray(listed) ? [...(listed as string[])].sort() : listed).toEqual(
      readdirSync(directory)
        .map((name) => `./paketi/citati/${name}`)
        .sort(),
    );
  });

  it("finds a package by the id of a work citation style", () => {
    expect(citationPackageOf("hr:efos")?.ishod).toBe("custom-spec");
    expect(citationPackageOf(null)).toBeNull();
    expect(citationPackageOf("hr:toString")).toBeNull();
  });
});
