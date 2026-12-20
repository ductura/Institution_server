// Exercise the real path matcher, HTTP handlers, Studio reader and DB adapter
// over scripted ActorTransaction rows. No sockets or real data.
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createRouter } from "../index.ts";
import { CEILING_IMPORT_SIZE_LIMITER, createImportRoutesFor } from "./index.ts";

const [vector] = (
  JSON.parse(
    readFileSync(
      new URL("../../contracts/vectors/work.imports.studio.post.json", import.meta.url),
      "utf8",
    ),
  ) as {
    vectors: {
      request: { body: { packageHash: string; fileBase64: string } };
      response: {
        body: {
          importId: string;
          packageHash: string;
          acceptedIds: string[];
          skippedIds: string[];
          repeated: boolean;
        };
      };
    }[];
  }
).vectors;
const body = vector!.request.body,
  receipt = vector!.response.body;
const blockId = receipt.acceptedIds[0]!;
const rows = (value: Record<string, unknown>) => ({ rows: [value], rowCount: 1 });
function setup() {
  const query = vi.fn<ActorTransaction["query"]>();
  const withActor: WithActor = (_token, run) => run({ query: query as ActorTransaction["query"] });
  const route = createRouter(createImportRoutesFor({ withActor }, CEILING_IMPORT_SIZE_LIMITER));
  async function send(payload: unknown, block: string | null = null, auth = true) {
    const str = JSON.stringify(payload);
    const req = Object.assign(Readable.from([Buffer.from(str)]), {
      url: "/api/v1/works/doc-a/imports/studio" + (block ? "/blocks/" + block : ""),
      method: block ? "GET" : "POST",
      headers: {
        "content-length": String(Buffer.byteLength(str)),
        cookie: auth ? "__Host-ductus_session=" + "A".repeat(43) : "",
      },
      headersDistinct: { "content-type": ["application/json"] },
    });
    let status = 0,
      result: unknown;
    const res = {
      writeHead(n: number) {
        status = n;
      },
      setHeader() {},
      getHeaderNames() {
        return [];
      },
      addTrailers() {},
      removeHeader() {},
      hasHeader() {
        return false;
      },
      end(text: string) {
        result = JSON.parse(text) as unknown;
      },
    };
    await route(req as unknown as IncomingMessage, res as unknown as ServerResponse);
    return { status, result };
  }
  return { query, send };
}
it("confirms only metadata; a retry returns the original partition", async () => {
  const { send, query } = setup();
  for (const repeated of [false, true]) {
    query
      .mockResolvedValueOnce(rows({ outcome: "allowed" }))
      .mockResolvedValueOnce(rows({ receipt: { ...receipt, repeated } }));
    expect(await send(body)).toEqual({ status: 200, result: { ...receipt, repeated } });
  }
  expect(query.mock.calls[1]![0]).toContain("confirm_studio_import");
  const projected = String(query.mock.calls[1]![1]![1]);
  expect(projected).not.toContain("Tlocrt");
  expect(projected).not.toContain("fileBase64");
  expect(JSON.parse(projected)).toEqual({
    packageHash: body.packageHash,
    exportedAt: "2026-12-19T15:00:00.000Z",
    blocks: [
      {
        kind: "text",
        blockId,
        hash: expect.any(String),
        projectionHash: expect.stringMatching(/^[0-9a-f]{64}$/u),
        history: null,
      },
    ],
  });
});
it("needs a session and ownership, honours gate and does not commit invalid input", async () => {
  const { send, query } = setup();
  expect((await send(body, null, false)).status).toBe(401);
  expect(query).not.toHaveBeenCalled();
  query.mockRejectedValueOnce({ code: "ZD403" });
  expect((await send(body)).status).toBe(404);
  query.mockResolvedValueOnce(rows({ outcome: "not_allowed" }));
  expect((await send(body)).status).toBe(403);
  for (const invalid of [
    { ...body, packageHash: "a".repeat(64) },
    { ...body, fileBase64: Buffer.from("DUCTURA8").toString("base64") },
  ]) {
    query.mockResolvedValueOnce(rows({ outcome: "allowed" }));
    expect((await send(invalid)).status).toBe(422);
  }
  expect(query).toHaveBeenCalledTimes(4);
  expect(query.mock.calls.every(([q]) => q.includes("import_gate"))).toBe(true);
});
it("reads only the requested block under owner scope and fails closed on a malformed result", async () => {
  const { send, query } = setup();
  const detail = {
    blockId,
    kind: "text",
    importId: receipt.importId,
    packageHash: body.packageHash,
    hash: "c".repeat(64),
    exportedAt: "2026-12-19T15:00:00.000Z",
    importedAt: "2026-12-19T15:05:00.000Z",
    history: null,
  };
  query
    .mockResolvedValueOnce(rows({ receipt: detail }))
    .mockRejectedValueOnce({ code: "ZD403" })
    .mockResolvedValueOnce(rows({ receipt: { ...detail, extra: "unexpected" } }));
  expect(await send({}, blockId)).toEqual({ status: 200, result: detail });
  expect((await send({}, blockId)).status).toBe(404);
  expect((await send({}, blockId)).status).toBe(503);
});
