import { PDFBool, PDFDict, PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { afterEach, expect, it, vi } from "vitest";

import { localPdfConverter } from "./libreoffice.ts";

const convert = localPdfConverter("http://127.0.0.1:3000")!;
const docx = Buffer.from([80, 75, 0, 255]);
const plain = "%PDF-1.7\n%%EOF";
const pdf = (body: string | Uint8Array<ArrayBuffer> = plain) =>
  new Response(body, { headers: { "content-type": "application/pdf" } });

function renderer() {
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  return send;
}

async function form(init: RequestInit) {
  const data = await new Response(init.body, { headers: init.headers! }).formData();
  const file = data.get("files");
  if (!(file instanceof File)) throw new Error("missing input");
  expect(Buffer.from(await file.arrayBuffer())).toEqual(docx);
  return data;
}

afterEach(() => vi.unstubAllGlobals());

// A structural fixture, not a PDF/UA conformance certificate. Only tests parse
// output PDFs, so the download path never needs to expand their object streams.
it("requests PDF/UA for a plain download and preserves the marked structure", async () => {
  const source = await PDFDocument.create();
  const page = source.addPage();
  const { context, catalog } = source;
  const root = context.obj({ ["Type"]: "StructTreeRoot" });
  const rootRef = context.register(root);
  const paragraph = context.register(
    context.obj({ ["Type"]: "StructElem", ["S"]: "P", ["P"]: rootRef, ["Pg"]: page.ref, ["K"]: 0 }),
  );
  root.set(PDFName.of("K"), paragraph);
  root.set(PDFName.of("ParentTree"), context.obj({ ["Nums"]: [0, [paragraph]] }));
  page.node.set(PDFName.of("StructParents"), context.obj(0));
  page.node.addContentStream(
    context.register(context.stream("/P <</MCID 0>> BDC 0 0 10 10 re f EMC")),
  );
  catalog.set(PDFName.of("MarkInfo"), context.obj({ ["Marked"]: true }));
  catalog.set(PDFName.of("StructTreeRoot"), rootRef);
  const send = renderer().mockResolvedValueOnce(pdf(new Uint8Array(await source.save())));
  const result = await convert(docx, "plain");
  const data = await form(send.mock.calls[0]![1]!);
  expect(data.get("pdfua")).toBe("true");
  expect(data.has("pdfa")).toBe(false);
  const parsed = await PDFDocument.load(result);
  const info = parsed.catalog.lookup(PDFName.of("MarkInfo"), PDFDict);
  expect(info.lookup(PDFName.of("Marked"), PDFBool).asBoolean()).toBe(true);
  const tree = parsed.catalog.lookup(PDFName.of("StructTreeRoot"), PDFDict);
  const child = tree.lookup(PDFName.of("K"), PDFDict);
  expect(child.lookup(PDFName.of("S"), PDFName).toString()).toBe("/P");
  expect(child.lookup(PDFName.of("K"), PDFNumber).asNumber()).toBe(0);
});

it("keeps the PDF/A-2b archive request separate", async () => {
  const send = renderer().mockResolvedValueOnce(pdf());
  await convert(docx, "archive");
  const data = await form(send.mock.calls[0]![1]!);
  expect(data.get("pdfa")).toBe("PDF/A-2b");
  expect(data.has("pdfua")).toBe(false);
});

it.each([
  [400, "unsupported field pdfua"],
  [422, "Field 'pdfua' is not supported"],
] as const)(
  "retries a rejected pdfua option once under the same deadline (%i)",
  async (status, message) => {
    const send = renderer()
      .mockResolvedValueOnce(new Response(message, { status }))
      .mockResolvedValueOnce(pdf());
    expect(await convert(docx, "plain")).toEqual(Buffer.from(plain));
    expect(send).toHaveBeenCalledTimes(2);
    const first = send.mock.calls[0]![1]!;
    const second = send.mock.calls[1]![1]!;
    expect(first.signal).toBeInstanceOf(AbortSignal);
    expect(second.signal).toBe(first.signal);
    expect((await form(first)).get("pdfua")).toBe("true");
    expect([...(await form(second)).keys()]).toEqual(["files"]);
  },
);

it.each([
  ["plain", 400, "invalid document"],
  ["plain", 400, "invalid document in pdfua mode"],
  ["plain", 422, "unknown input format"],
  ["plain", 500, "unsupported field pdfua"],
  ["plain", 400, "unsupported field pdfua" + " ".repeat(4096)],
  ["archive", 400, "unsupported field pdfua"],
] as const)("does not retry %s conversion failures (%i)", async (mode, status, reason) => {
  const send = renderer().mockResolvedValueOnce(new Response(reason, { status }));
  await expect(convert(docx, mode)).rejects.toThrow("PDF conversion failed");
  expect(send).toHaveBeenCalledTimes(1);
});
