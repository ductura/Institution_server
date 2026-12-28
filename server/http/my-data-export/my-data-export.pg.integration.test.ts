// POST-SRV-MOJI-PODACI on a real database: the whole path of the download of
// one's own data over the live database roles (migration 20261225260000).
// Ana and Dora (fak-a) each have a name, a personal setting with its history
// and a direct conversation in which both wrote. Ana asks through
// profile.my-data-exports.post and gets the link once; a second request while
// it is open is 409; the link hands out the ZIP once without a session, then
// 410. The package holds Ana's data and nothing of Dora: not her name, her
// setting, her message or her id. A fourth request within 24 hours is 429, and
// the teacher Vesna gets her own package too. All persons, texts and tokens
// are invented.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createTestDatabase, exclusive } from "../../../test-support/database/index.ts";
import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { createMyDataExports, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";

import { createMyDataExportRoutes } from "./index.ts";

const institution = readFileSync(
  new URL("../../../db/main/tests/fixtures/institution.inc", import.meta.url),
  "utf8",
);
const ORIGIN = "https://ductura.example.invalid";
const ASK = "/api/v1/profile/my-data-exports";
const DOWNLOAD = "/api/v1/profile/my-data-export/";
// Session tokens of institution.inc: one letter per person.
const VESNA = "A";
const ANA = "D";
const DORA = "E";
const DORA_ID = "00000000-0000-4000-8000-000000000105";

const SEED = `
INSERT INTO identity.person_name (user_id, institution_id, given_name, family_name)
SELECT pg_temp.id(p.who), pg_temp.id('fak_a'), p.given, p.family
  FROM (VALUES ('ana', 'Ana', 'Izmišljena'), ('dora', 'Dora', 'Tajnović')) AS p (who, given, family);
INSERT INTO settings.value (level, institution_id, user_id, key, value)
VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('ana'), 'sound.enabled', 'true'),
       ('personal', pg_temp.id('fak_a'), pg_temp.id('dora'), 'sound.enabled', '"dorina-tajna-vrijednost"');
INSERT INTO settings.change (level, institution_id, user_id, key, old_value, new_value, cause, changed_by,
                             changed_by_institution)
VALUES ('personal', pg_temp.id('fak_a'), pg_temp.id('ana'), 'sound.enabled', NULL, 'true', 'set',
        pg_temp.id('ana'), pg_temp.id('fak_a')),
       ('personal', pg_temp.id('fak_a'), pg_temp.id('dora'), 'sound.enabled', NULL, '"dorina-tajna-vrijednost"',
        'set', pg_temp.id('dora'), pg_temp.id('fak_a'));
INSERT INTO institution.conversation (id, institution_id, kind, created_by, direct_low, direct_high)
VALUES ('00000000-0000-4000-8000-0000000004d1', pg_temp.id('fak_a'), 'direct', pg_temp.id('dora'),
        pg_temp.id('ana'), pg_temp.id('dora'));
INSERT INTO institution.conversation_member (conversation_id, institution_id, user_id)
SELECT '00000000-0000-4000-8000-0000000004d1', pg_temp.id('fak_a'), pg_temp.id(w) FROM unnest(ARRAY['ana', 'dora']) w;
INSERT INTO institution.conversation_message (institution_id, conversation_id, sender_id, body)
VALUES (pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000004d1', pg_temp.id('dora'), 'Izmišljena Dorina poruka.'),
       (pg_temp.id('fak_a'), '00000000-0000-4000-8000-0000000004d1', pg_temp.id('ana'), 'Izmišljena Anina poruka.');
`;

it("asks for and hands out one's own data once, and never another person's", async () => {
  const db = await createTestDatabase("main", { authority: true });
  await db.exec(institution);
  await db.exec(SEED);
  const as =
    (role: string): WithActor =>
    (token, run) =>
      exclusive(db, async () => {
        await db.query("SELECT set_config('app.session_token', $1, true)", [token ?? ""]);
        await db.exec(`SET LOCAL ROLE ${role}`);
        try {
          return await run({
            async query<Row>(text: string, values?: readonly unknown[]) {
              const { rows: found } = await db.query<Row>(text, [...(values ?? [])]);
              return { rows: found, rowCount: found.length };
            },
          });
        } finally {
          await db.exec("RESET ROLE");
        }
      });
  const server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: ORIGIN }),
    databases: createDatabases(),
    routes: createMyDataExportRoutes({
      exports: createMyDataExports(as("ductus_app")),
      recordActivity: async () => undefined,
    }),
  });
  try {
    const ask = async (actor: string) => {
      const got = await fetch(`http://127.0.0.1:${server.port}${ASK}`, {
        method: "POST",
        headers: {
          cookie: `__Host-ductus_session=${actor.repeat(43)}`,
          origin: ORIGIN,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: "{}",
      });
      return { status: got.status, body: (await got.json()) as Record<string, string> };
    };
    const download = (token: string) => fetch(`http://127.0.0.1:${server.port}${DOWNLOAD}${token}`);

    // Ana asks and gets the link once; the database keeps only its hash.
    const made = await ask(ANA);
    expect(made.status).toBe(201);
    const { exportId, token, expiresAt } = made.body;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const stored = await db.query<{ status: string; hash: Buffer; expires: Date }>(
      "SELECT status, token_hash AS hash, expires_at AS expires FROM app.my_data_export WHERE id = $1",
      [exportId],
    );
    expect(stored.rows[0]!.status).toBe("ready");
    expect(stored.rows[0]!.hash.equals(createHash("sha256").update(token!, "utf8").digest())).toBe(
      true,
    );
    expect(stored.rows[0]!.expires.toISOString()).toBe(expiresAt);
    const second = await ask(ANA);
    expect(second.status).toBe(409);
    expect(second.body.reason).toBe("my_data_export_already_open");

    // Dora's own link never opens Ana's package, and a made-up one nothing.
    const dora = await ask(DORA);
    expect(dora.status).toBe(201);
    expect(dora.body.token).not.toBe(token);
    expect((await download("IzmisljeniTokenKojiNePostoji0123456789abcde")).status).toBe(410);

    // The link, without a session, gives Ana's package once.
    const first = await download(token!);
    expect(first.status).toBe(200);
    const files = unzipStored(new Uint8Array(await first.arrayBuffer()));
    const json = new TextDecoder().decode(files.get("moji-podaci.json"));
    const html = new TextDecoder().decode(files.get("moji-podaci.html"));
    const data = JSON.parse(json) as {
      exportId: string;
      profile: { givenName: string; roles: string[] };
      settings: { key: string; value: unknown }[];
      settingsHistory: { key: string; changedByMe: boolean }[];
      messages: { body: string }[];
      workMessages: unknown[];
      versionNotes: unknown[];
    };
    expect(data.exportId).toBe(exportId);
    expect(data.profile.givenName).toBe("Ana");
    expect(data.profile.roles).toEqual(["student"]);
    expect(data.settings).toEqual([
      { key: "sound.enabled", value: true, updatedAt: expect.any(String) },
    ]);
    expect(data.settingsHistory).toEqual([
      expect.objectContaining({ key: "sound.enabled", changedByMe: true }),
    ]);
    expect(data.messages.map((m) => m.body)).toEqual(["Izmišljena Anina poruka."]);
    expect(data.workMessages).toEqual([]);
    expect(data.versionNotes).toEqual([]);
    for (const text of [json, html]) {
      expect(text).toContain("Izmišljena Anina poruka.");
      for (const other of ["Dora", "Tajnović", "dorina-tajna", "Dorina poruka", DORA_ID]) {
        expect(text).not.toContain(other);
      }
    }
    expect((await download(token!)).status).toBe(410);
    const used = await db.query<{ status: string; hash: Buffer | null }>(
      "SELECT status, token_hash AS hash FROM app.my_data_export WHERE id = $1",
      [exportId],
    );
    expect(used.rows[0]).toEqual({ status: "downloaded", hash: null });

    // After the download Ana may ask again, up to three times in 24 hours.
    const again = await ask(ANA);
    expect(again.status).toBe(201);
    expect((await download(again.body.token!)).status).toBe(200);
    const third = await ask(ANA);
    expect(third.status).toBe(201);
    expect((await download(third.body.token!)).status).toBe(200);
    const fourth = await ask(ANA);
    expect(fourth.status).toBe(429);
    expect(fourth.body.reason).toBe("my_data_export_daily_limit");

    // A teacher gets her own package too.
    const vesna = await ask(VESNA);
    expect(vesna.status).toBe(201);
    const hers = unzipStored(
      new Uint8Array(await (await download(vesna.body.token!)).arrayBuffer()),
    );
    const vesnaData = JSON.parse(new TextDecoder().decode(hers.get("moji-podaci.json"))) as {
      profile: { roles: string[] };
      messages: unknown[];
    };
    expect(vesnaData.profile.roles).toEqual(["teacher"]);
    expect(vesnaData.messages).toEqual([]);
  } finally {
    await server.close();
    await db.close();
  }
});
