// AI-RAZINE-FAKULTET-RUTE-SRV (migration 20261226100000): the faculty's AI
// levels on a real server over the real RPCs. Vesna, a teacher of fak-a, reads
// the template; Ana, a student, is refused; Iva, the administrator, adds,
// renames and retires a level; the same level again changes nothing, another
// one under the key is 409, an unknown key 404, the last level in use 409.
// The people are those of the shared pgTAP fixture; every name is invented.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase } from "../../test-support/database/index.ts";
import type { WithActor } from "../database/index.ts";

import { createAiLevelRoutesFor } from "./ai-levels.ts";
import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";

const FIXTURE = new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url);
const ORIGIN = "https://ductura.example.invalid";
const VESNA = "A"; // teacher of fak-a
const IVA = "C"; // administrator of fak-a
const ANA = "D"; // student of fak-a
const LEVEL = {
  key: "jezik",
  nameHr: "Jezična pomoć",
  nameEn: "Language help",
  descriptionHr: "Samo lektoriranje i prevođenje.",
  descriptionEn: "Proofreading and translation only.",
  aiPolicy: "partially_allowed",
  aiPurposes: ["translation", "proofreading"],
  lektaAllowed: true,
  aiTextWithDeclaration: false,
  declarationRequired: true,
};

it("reads the template, then adds, renames and retires levels by the database's rules", async () => {
  const db = await createTestDatabase("main", { authority: true });
  let server: Running | undefined;
  try {
    await db.exec(readFileSync(FIXTURE, "utf8"));
    const withActor: WithActor = async (token, run) => {
      await db.query("SELECT set_config('app.session_token', $1, true)", [token]);
      await db.exec("SET LOCAL ROLE ductus_app");
      try {
        return await run({
          async query<Row>(text: string, values?: readonly unknown[]) {
            const { rows } = await db.query<Row>(text, [...(values ?? [])]);
            return { rows, rowCount: rows.length };
          },
        });
      } finally {
        await db.exec("RESET ROLE");
      }
    };
    server = await startServer({
      host: "127.0.0.1",
      port: 0,
      databases: createDatabases(),
      layers: createLayers({ expectedOrigin: ORIGIN }),
      routes: createAiLevelRoutesFor({ withActor }),
    });
    const call = async (actor: string, method: string, path: string, body?: unknown) => {
      const got = await fetch(
        `http://127.0.0.1:${server!.port}/api/v1/institution/ai-levels${path}`,
        {
          method,
          headers: {
            cookie: `__Host-ductus_session=${actor.repeat(43)}`,
            origin: ORIGIN,
            "sec-fetch-site": "same-origin",
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
      );
      const text = await got.text();
      return { status: got.status, body: text === "" ? null : (JSON.parse(text) as unknown) };
    };
    const keys = async () => {
      const got = await call(VESNA, "GET", "");
      const levels = (got.body as { levels: { key: string; retiredAt: string | null }[] }).levels;
      return levels.map((l) => `${l.key}:${l.retiredAt === null ? "in" : "out"}`).join(" ");
    };

    const template = await call(VESNA, "GET", "");
    expect(template.status).toBe(200);
    expect(template.body).toMatchObject({
      levels: [
        { key: "prohibited", template: true, aiPurposes: null, declarationRequired: false },
        { key: "partially_allowed", template: true },
        { key: "encouraged", template: true, aiTextWithDeclaration: true },
      ],
    });
    expect((await call(ANA, "GET", "")).status).toBe(403);
    expect((await call(VESNA, "POST", "", LEVEL)).status).toBe(403);

    expect(await call(IVA, "POST", "", LEVEL)).toEqual({ status: 200, body: { created: true } });
    expect(await call(IVA, "POST", "", LEVEL)).toEqual({ status: 200, body: { created: false } });
    expect((await call(IVA, "POST", "", { ...LEVEL, aiPurposes: ["proofreading"] })).status).toBe(
      409,
    );
    expect((await call(IVA, "POST", "", { ...LEVEL, key: "x", aiPurposes: [] })).status).toBe(422);
    // A text the database cannot hold, or refuses as invisible, is 422 and stores nothing.
    for (const text of ["a\u0000b", "a\uD83Db", "a\u200Bb"]) {
      const wrong = { ...LEVEL, key: "x", descriptionHr: text };
      expect((await call(IVA, "POST", "", wrong)).status).toBe(422);
    }
    expect(await keys()).toBe("prohibited:in partially_allowed:in encouraged:in jezik:in");
    const added = await call(IVA, "GET", "");
    expect((added.body as { levels: unknown[] }).levels[3]).toMatchObject({
      key: "jezik",
      aiPurposes: ["proofreading", "translation"],
      template: false,
      retiredAt: null,
    });

    const names = {
      nameHr: "Jezik",
      nameEn: "Language",
      descriptionHr: "Izmišljeni opis.",
      descriptionEn: "A made-up description.",
    };
    expect(await call(IVA, "PUT", "/jezik", names)).toEqual({
      status: 200,
      body: { changed: true },
    });
    expect(await call(IVA, "PUT", "/jezik", names)).toEqual({
      status: 200,
      body: { changed: false },
    });
    expect((await call(IVA, "PUT", "/nema", names)).status).toBe(404);
    expect((await call(IVA, "PUT", "/Jezik", names)).status).toBe(422);

    // Retiring takes no body: one that is sent is refused and nothing is retired.
    expect(await call(IVA, "POST", "/prohibited/retire", {})).toMatchObject({
      status: 413,
      body: { code: "body_too_large" },
    });
    expect(await keys()).toBe("prohibited:in partially_allowed:in encouraged:in jezik:in");

    for (const key of ["prohibited", "partially_allowed", "encouraged"]) {
      expect(await call(IVA, "POST", `/${key}/retire`)).toEqual({
        status: 200,
        body: { changed: true },
      });
    }
    expect(await call(IVA, "POST", "/encouraged/retire")).toEqual({
      status: 200,
      body: { changed: false },
    });
    expect((await call(IVA, "POST", "/jezik/retire")).status).toBe(409);
    expect((await call(IVA, "POST", "/nema/retire")).status).toBe(404);
    expect(await keys()).toBe("prohibited:out partially_allowed:out encouraged:out jezik:in");
    const retired = await call(VESNA, "GET", "");
    expect(
      (retired.body as { levels: { retiredAt: string | null }[] }).levels[0]?.retiredAt,
    ).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  } finally {
    await server?.close();
    await db.close();
  }
});
