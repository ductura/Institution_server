// The places over real records of works of document v5: both texts replayed from
// their segments, and every record the server cannot vouch for refused whole.
import { describe, expect, it } from "vitest";

import { buildV5Work, v5ParagraphId, type V5Work } from "../../../test-support/v5-work/index.ts";
import type { OwnReuseRecord } from "../../database/index.ts";
import {
  createEditStepsV1OnV2Replayer,
  createEditStepsV1Replayer,
  createEditStepsV3Replayer,
  createEditStepsV4Replayer,
  createEditStepsV5Replayer,
  InMemoryEvidencePayloadStore,
} from "../../external/storage/index.ts";

import { readOwnReuse } from "./index.ts";

const INSTITUTION = "00000000-0000-4000-8000-00000000a001";
const SHARED =
  "Uzorak obuhvaća sto dvadeset studenata druge godine koji su upitnik ispunili tijekom zimskog semestra";
const replayers = {
  v1: createEditStepsV1Replayer(),
  v2: createEditStepsV1OnV2Replayer(),
  v3: createEditStepsV3Replayer(),
  v4: createEditStepsV4Replayer(),
  v5: createEditStepsV5Replayer(),
};

async function stored(store: InMemoryEvidencePayloadStore, id: string, work: V5Work) {
  for (const [index, canonicalPayload] of work.segments.entries()) {
    await store.putImmutable({
      institutionId: INSTITUTION,
      evidencePackageId: `pkg-${id}`,
      segmentHash: work.hashes[index]!,
      canonicalPayload,
    });
  }
  const record: OwnReuseRecord = {
    institutionId: INSTITUTION,
    evidencePackageId: `pkg-${id}`,
    documentId: `doc-${id}`,
    segmentHashes: work.hashes,
  };
  return record;
}

async function setUp() {
  const store = new InMemoryEvidencePayloadStore();
  const current = await stored(
    store,
    "novi",
    await buildV5Work("doc-novi", ["Uvod novoga rada.", `Kako je opisano: ${SHARED}.`]),
  );
  const earlier = await stored(
    store,
    "raniji",
    await buildV5Work("doc-raniji", ["Raniji uvod.", "Metoda.", `${SHARED.toUpperCase()}!`]),
  );
  return { store, deps: { payloads: store, replayers }, current, earlier };
}

describe("readOwnReuse", () => {
  it("gives the place in both texts, with the words of the current one", async () => {
    const { deps, current, earlier } = await setUp();
    expect(await readOwnReuse(deps, current, earlier)).toEqual({
      status: "ok",
      more: false,
      places: [
        {
          current: { block: 1, start: 17, end: 17 + SHARED.length, blockId: v5ParagraphId(2) },
          earlier: { block: 2, start: 0, end: SHARED.length, blockId: v5ParagraphId(3) },
          text: SHARED,
        },
      ],
    });
  });

  it("reads only as far as the record it was given", async () => {
    const { deps, current, earlier } = await setUp();
    const upTo = { ...earlier, segmentHashes: earlier.segmentHashes.slice(0, 2) };
    expect(await readOwnReuse(deps, current, upTo)).toEqual({
      status: "ok",
      places: [],
      more: false,
    });
  });

  it("has no place for a work without a recorded change, on either side", async () => {
    const { deps, current, earlier } = await setUp();
    const none = { status: "ok", places: [], more: false };
    expect(await readOwnReuse(deps, { ...current, segmentHashes: [] }, earlier)).toEqual(none);
    expect(await readOwnReuse(deps, current, { ...earlier, segmentHashes: [] })).toEqual(none);
  });

  it("is unavailable, never no places, when a segment is missing or of another work", async () => {
    const { deps, current, earlier } = await setUp();
    const empty = { ...deps, payloads: new InMemoryEvidencePayloadStore() };
    expect(await readOwnReuse(empty, current, earlier)).toMatchObject({ status: "unavailable" });
    const renamed = { ...earlier, documentId: "doc-tudi" };
    expect(await readOwnReuse(deps, current, renamed)).toMatchObject({ status: "unavailable" });
  });

  it("refuses a text over the bound whole", async () => {
    const { deps, store, earlier } = await setUp();
    const long = Array.from({ length: 6 }, () => "riječ ".repeat(20_000).trim());
    const current = await stored(store, "dugi", await buildV5Work("doc-dugi", long));
    expect(await readOwnReuse(deps, current, earlier)).toEqual({ status: "too_large" });
  });

  it("reads one record at a time", async () => {
    const { store, current, earlier } = await setUp();
    const read: string[] = [];
    const payloads = {
      readImmutable: (location: Parameters<InMemoryEvidencePayloadStore["readImmutable"]>[0]) => {
        read.push(location.evidencePackageId);
        return store.readImmutable(location);
      },
    };
    await readOwnReuse({ payloads, replayers }, current, earlier);
    expect(read).toEqual(["pkg-novi", "pkg-novi", "pkg-raniji", "pkg-raniji", "pkg-raniji"]);
  });
});
