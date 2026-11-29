// POG-BACKUP-S3: an in-memory S3 for the tests of the offsite copy. Tests
// only: it listens on 127.0.0.1 and is never part of dist/server.js. Every
// request must carry a SigV4 signature that @smithy/signature-v4, the AWS
// reference implementation, computes the same way, and a PUT whose body does
// not match its signed SHA-256 is refused, as S3 does. It answers what the
// offsite copy asks: PUT, GET and DELETE of an object and ListObjectsV2 with
// prefix, delimiter and continuation token. Hooks inject failures.
import { createHash, createHmac, type Hash, type Hmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { SignatureV4 } from "@smithy/signature-v4";

type SourceData = string | ArrayBuffer | ArrayBufferView;

function bytes(data: SourceData): string | Uint8Array {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

class NodeSha256 {
  private readonly hash: Hash | Hmac;

  constructor(secret?: SourceData) {
    this.hash = secret === undefined ? createHash("sha256") : createHmac("sha256", bytes(secret));
  }

  update(data: SourceData): void {
    this.hash.update(bytes(data));
  }

  digest(): Promise<Uint8Array> {
    return Promise.resolve(new Uint8Array(this.hash.digest()));
  }
}

export type FakeS3Request = { method: string; key: string; query: Record<string, string> };

export type FakeS3Options = {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Keys per ListObjectsV2 page (S3: 1000). */
  pageSize?: number;
  /** A status to answer instead of handling the request, or null to handle it. */
  intercept?: (request: FakeS3Request) => number | null;
  /** Whether to send the headers and half the body of a GET, then drop the connection. */
  breakBody?: (request: FakeS3Request) => boolean;
  /** What is stored for an accepted PUT; lets a test model a store that loses bytes. */
  store?: (key: string, body: Buffer) => Buffer;
};

export type FakeS3 = {
  endpoint: string;
  objects: Map<string, Buffer>;
  requests: FakeS3Request[];
  close(): Promise<void>;
};

const escapeXml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function reply(res: ServerResponse, status: number, body = "", type = "application/xml"): void {
  res.writeHead(status, {
    "content-type": type,
    "content-length": String(Buffer.byteLength(body)),
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

async function signatureMatches(
  options: FakeS3Options,
  req: IncomingMessage,
  path: string,
  query: Record<string, string>,
): Promise<boolean> {
  const authorization = req.headers.authorization ?? "";
  const amzDate = String(req.headers["x-amz-date"] ?? "");
  const payload = String(req.headers["x-amz-content-sha256"] ?? "");
  const date = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(amzDate);
  if (date === null || !/^[0-9a-f]{64}$/.test(payload)) return false;
  const [, y, mo, d, h, mi, s] = date.map(Number) as number[];
  const signingDate = new Date(Date.UTC(y!, mo! - 1, d!, h!, mi!, s!));
  const host = String(req.headers.host ?? "");
  const [hostname, port] = host.split(":");
  const reference = new SignatureV4({
    credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
    region: options.region,
    service: "s3",
    sha256: NodeSha256,
    uriEscapePath: false,
    applyChecksum: false,
  });
  const signed = await reference.sign(
    {
      method: req.method ?? "",
      protocol: "http:",
      hostname: hostname ?? "",
      ...(port === undefined ? {} : { port: Number(port) }),
      path,
      query,
      headers: { host, "x-amz-content-sha256": payload, "x-amz-date": amzDate },
    },
    { signingDate },
  );
  return signed.headers["authorization"] === authorization;
}

function listing(
  options: FakeS3Options,
  objects: Map<string, Buffer>,
  query: Record<string, string>,
): string {
  const prefix = query["prefix"] ?? "";
  const delimiter = query["delimiter"];
  const entries = new Set<string>();
  for (const key of [...objects.keys()].sort()) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    const cut = delimiter === undefined ? -1 : rest.indexOf(delimiter);
    entries.add(cut === -1 ? key : `${prefix}${rest.slice(0, cut + 1)}`);
  }
  const all = [...entries].sort();
  const start =
    query["continuation-token"] === undefined ? 0 : Number(query["continuation-token"].slice(2));
  const size = options.pageSize ?? 1000;
  const page = all.slice(start, start + size);
  const truncated = start + size < all.length;
  const items = page
    .map((entry) =>
      delimiter !== undefined && entry.endsWith(delimiter) && !objects.has(entry)
        ? `<CommonPrefixes><Prefix>${escapeXml(entry)}</Prefix></CommonPrefixes>`
        : `<Contents><Key>${escapeXml(entry)}</Key><Size>${objects.get(entry)?.length ?? 0}</Size></Contents>`,
    )
    .join("");
  // The token carries an & so the client must unescape and re-encode it.
  const next = truncated
    ? `<NextContinuationToken>${escapeXml(`&p${start + size}`)}</NextContinuationToken>`
    : "";
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult><Name>${options.bucket}</Name>` +
    `<Prefix>${escapeXml(prefix)}</Prefix><KeyCount>${page.length}</KeyCount>` +
    `<IsTruncated>${truncated}</IsTruncated>${next}${items}</ListBucketResult>`
  );
}

export async function startFakeS3(options: FakeS3Options): Promise<FakeS3> {
  const objects = new Map<string, Buffer>();
  const requests: FakeS3Request[] = [];
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const query = Object.fromEntries(url.searchParams);
    const bucketPath = `/${options.bucket}`;
    if (url.pathname !== bucketPath && !url.pathname.startsWith(`${bucketPath}/`)) {
      await readBody(req);
      return reply(res, 404, "<Error><Code>NoSuchBucket</Code></Error>");
    }
    const key = url.pathname.slice(bucketPath.length + 1);
    const request = { method: req.method ?? "", key, query };
    requests.push(request);
    const body = await readBody(req);
    if (!(await signatureMatches(options, req, url.pathname, query))) {
      return reply(res, 403, "<Error><Code>SignatureDoesNotMatch</Code></Error>");
    }
    const forced = options.intercept?.(request) ?? null;
    if (forced !== null) return reply(res, forced, "<Error><Code>Injected</Code></Error>");
    if (req.method === "PUT" && key !== "") {
      const sha = createHash("sha256").update(body).digest("hex");
      if (sha !== req.headers["x-amz-content-sha256"]) {
        return reply(res, 400, "<Error><Code>XAmzContentSHA256Mismatch</Code></Error>");
      }
      objects.set(key, options.store?.(key, body) ?? body);
      return reply(res, 200);
    }
    if (req.method === "GET" && key === "" && query["list-type"] === "2") {
      return reply(res, 200, listing(options, objects, query));
    }
    if (req.method === "GET" && key !== "") {
      const object = objects.get(key);
      if (object === undefined) return reply(res, 404, "<Error><Code>NoSuchKey</Code></Error>");
      res.writeHead(200, { "content-length": String(object.length) });
      if (options.breakBody?.(request) === true) {
        res.write(object.subarray(0, Math.floor(object.length / 2)), () => res.destroy());
        return;
      }
      res.end(object);
      return;
    }
    if (req.method === "DELETE" && key !== "") {
      objects.delete(key);
      return reply(res, 204);
    }
    return reply(res, 405);
  };
  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => reply(res, 500));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    objects,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
