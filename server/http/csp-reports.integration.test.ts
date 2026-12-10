// SIG-OTPORNOST-SRV: the two CSP report routes on a real server with the real
// pipeline and router. Every vector is sent as its bytes; a report needs no
// Origin and no login; a line holds the two closed codes and nothing of the
// report itself; the lines are capped per minute while the answer stays 204;
// step 4 limits the routes like any other. All values are invented.
import { readFileSync } from "node:fs";
import { connect } from "node:net";

import { createFakeClock } from "@ductura/test-fakes";
import { afterEach, describe, expect, it } from "vitest";

import { createRateLimiter, type RateLimits } from "../traffic/index.ts";

import { CSP_REPORT_LOG_MAX_PER_MINUTE, createCspReportRoutes } from "./csp-reports.ts";
import { createDatabases } from "./databases.ts";
import { createLayers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";

type Vector = {
  name: string;
  request: { headers: Record<string, string>; rawBody: string };
  response: { status: number; body?: Record<string, unknown> };
};
const vectorsOf = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const FILES = [
  ["csp.reports.post", "/api/v1/csp-reports", "application/reports+json"],
  ["csp.report-uri.post", "/api/v1/csp-report-uri", "application/csp-report"],
] as const;
const ORIGIN = "https://ductura.example.invalid";

let server: Running | undefined;
const lines: { level: string; event: string; fields: Record<string, unknown> }[] = [];
let nowMs = 0;

async function start(perIp = 3000) {
  const limits: RateLimits = {
    login: { perIp: 30, perAccount: null },
    enroll: { perIp: 60, perAccount: 10 },
    save: { perIp: 1200, perAccount: 120 },
    default: { perIp, perAccount: 300 },
  };
  const clock = createFakeClock(0);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({
      expectedOrigin: ORIGIN,
      rateLimiter: createRateLimiter({ limits, now: clock.nowMs, sessionTokenOf: () => null }),
    }),
    databases: createDatabases(),
    routes: createCspReportRoutes({
      line: (level, event, fields) =>
        lines.push({ level, event, fields: fields as Record<string, unknown> }),
      now: () => nowMs,
      timeoutMs: 300,
    }),
  });
  return server;
}
afterEach(async () => {
  lines.length = 0;
  nowMs = 0;
  await server?.close();
  server = undefined;
});

type Answer = { status: number; head: Record<string, string>; body: string };
function send(raw: Buffer): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const socket = connect(server!.port, "127.0.0.1");
    let text = "";
    socket.write(raw);
    const finish = () => {
      const [head = "", ...rest] = text.split("\r\n\r\n");
      const headers: Record<string, string> = {};
      for (const field of head.split("\r\n").slice(1)) {
        const at = field.indexOf(":");
        headers[field.slice(0, at).toLowerCase()] = field.slice(at + 1).trim();
      }
      return { status: Number(head.split(" ")[1]), head: headers, body: rest.join("\r\n\r\n") };
    };
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
      const answer = finish();
      if (!text.includes("\r\n\r\n")) return;
      if (Buffer.byteLength(answer.body) >= Number(answer.head["content-length"] ?? 0)) {
        socket.destroy();
        resolve(answer);
      }
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(finish()));
  });
}

function request(path: string, headers: Record<string, string>, body: string | Buffer): Buffer {
  const all = { host: "127.0.0.1", "content-length": String(Buffer.byteLength(body)), ...headers };
  const head = `POST ${path} HTTP/1.1\r\n${Object.entries(all)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\r\n")}\r\n\r\n`;
  return Buffer.concat([Buffer.from(head, "latin1"), Buffer.from(body)]);
}

const REPORT = (directive: string) =>
  JSON.stringify([
    {
      type: "csp-violation",
      url: "https://ductura.example.invalid/zadaci?izmisljeno=tajna",
      body: {
        documentURL: "https://ductura.example.invalid/zadaci?izmisljeno=tajna",
        blockedURL: "https://drugo.example.invalid/skripta.js",
        effectiveDirective: directive,
        originalPolicy: "script-src 'self'; report-to csp",
        sample: "izmisljeni-uzorak",
        disposition: "report",
      },
    },
  ]);
const postReport = (body: string, headers: Record<string, string> = {}) =>
  send(
    request(
      "/api/v1/csp-reports",
      { "content-type": "application/reports+json", ...headers },
      body,
    ),
  );

// A short body under a longer Content-Length is, on a real socket, a wait
// (408) or a client gone; the reader's own 400 for these two is
// mutation-request.test.ts.
const SOCKET_UNREACHABLE = new Set(["content-length-mismatch", "body-stream-error"]);

describe.each(FILES)("every vector of %s", (id, path) => {
  it.each(
    vectorsOf(id)
      .filter((v) => !SOCKET_UNREACHABLE.has(v.name))
      .map((v) => [v.name, v] as const),
  )("%s", async (_name, v) => {
    await start();
    const answer = await send(request(path, v.request.headers, v.request.rawBody));
    expect(answer.status).toBe(v.response.status);
    if (v.name === "content-length-invalid") return; // Node's parser answers -1 itself.
    expect(answer.head["set-cookie"]).toBeUndefined();
    if (v.response.status === 204) {
      expect(answer.head["cache-control"]).toBe("no-store");
      expect(answer.body).toBe("");
      return;
    }
    expect(JSON.parse(answer.body)).toMatchObject(v.response.body ?? {});
  });
});

describe("a report", () => {
  it("needs no Origin, no fetch metadata and no login", async () => {
    await start();
    expect((await postReport(REPORT("img-src"))).status).toBe(204);
    expect(lines).toEqual([
      {
        level: "warn",
        event: "csp.violation_reported",
        fields: { directive: "img_src", disposition: "report" },
      },
    ]);
  });

  it("is taken from a cross-site page too and reads no cookie", async () => {
    await start();
    const answer = await postReport(REPORT("script-src-elem"), {
      origin: "https://drugo.example.invalid",
      "sec-fetch-site": "cross-site",
      cookie: "__Host-ductus_session=izmisljeni-token-0001",
    });
    expect(answer.status).toBe(204);
    expect(answer.head["set-cookie"]).toBeUndefined();
  });

  it("leaves no address, sample or policy in the line", async () => {
    await start();
    await postReport(REPORT("script-src-elem"));
    const text = JSON.stringify(lines);
    for (const part of [
      "example.invalid",
      "izmisljeno",
      "tajna",
      "uzorak",
      "'self'",
      "report-to",
    ]) {
      expect(text).not.toContain(part);
    }
  });

  it("of the report-uri form is read the same way", async () => {
    await start();
    const body = JSON.stringify({
      "csp-report": {
        "document-uri": "https://ductura.example.invalid/zadaci",
        "violated-directive": "style-src 'self' 'unsafe-inline'",
        disposition: "enforce",
      },
    });
    const answer = await send(
      request("/api/v1/csp-report-uri", { "content-type": "application/csp-report" }, body),
    );
    expect(answer.status).toBe(204);
    expect(lines.map((line) => line.fields)).toEqual([
      { directive: "style_src", disposition: "enforce" },
    ]);
  });

  it("on the wrong route is 415", async () => {
    await start();
    const answer = await send(
      request("/api/v1/csp-report-uri", { "content-type": "application/reports+json" }, "[]"),
    );
    expect(answer.status).toBe(415);
    expect(lines).toEqual([]);
  });
});

describe("the per-minute cap", () => {
  it("drops lines past the cap and keeps answering 204, then opens again", async () => {
    await start();
    const many = JSON.stringify(
      Array.from({ length: 100 }, () => ({
        type: "csp-violation",
        body: { effectiveDirective: "img-src", disposition: "report" },
      })),
    );
    for (let i = 0; i < 3; i += 1) expect((await postReport(many)).status).toBe(204);
    expect(lines).toHaveLength(CSP_REPORT_LOG_MAX_PER_MINUTE);
    nowMs = 59_999;
    expect((await postReport(REPORT("img-src"))).status).toBe(204);
    expect(lines).toHaveLength(CSP_REPORT_LOG_MAX_PER_MINUTE);
    nowMs = 60_000;
    expect((await postReport(REPORT("img-src"))).status).toBe(204);
    expect(lines).toHaveLength(CSP_REPORT_LOG_MAX_PER_MINUTE + 1);
  });
});

describe("the rate limit", () => {
  it("limits reports per address under the default class (429)", async () => {
    await start(2);
    expect((await postReport(REPORT("img-src"))).status).toBe(204);
    expect((await postReport(REPORT("img-src"))).status).toBe(204);
    const limited = await postReport(REPORT("img-src"));
    expect(limited.status).toBe(429);
    expect(JSON.parse(limited.body)).toMatchObject({ code: "too_many_requests" });
    expect(lines).toHaveLength(2);
  });

  it("refuses a body over 64 KiB (413) and logs nothing", async () => {
    await start();
    const answer = await postReport(`[${" ".repeat(64 * 1024)}]`);
    expect(answer.status).toBe(413);
    expect(lines).toEqual([]);
  });
});
