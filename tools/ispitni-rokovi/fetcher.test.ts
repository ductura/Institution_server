import { describe, expect, it, vi } from "vitest";

import { createFetcher, domainOf, parseRobots, robotsAllows, type FetchFn } from "./fetcher.ts";

function setup(routes: Record<string, { status: number; body?: string }>) {
  const log: { url: string; at: number; ua: string | undefined }[] = [];
  let clock = 1_000;
  const fetchFn: FetchFn = async (url, init) => {
    log.push({ url, at: clock, ua: init.headers["user-agent"] });
    const route = routes[url] ?? { status: 404 };
    const bytes = new TextEncoder().encode(route.body ?? "");
    return { status: route.status, arrayBuffer: async () => bytes.buffer as ArrayBuffer };
  };
  const fetcher = createFetcher({
    fetchFn,
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
  });
  return { fetcher, log };
}

describe("robots.txt", () => {
  it("takes our group over *, longest match wins, allow wins a tie", () => {
    const rules = parseRobots(
      "User-agent: *\nDisallow: /\n\nUser-agent: DucturaRokovi\nDisallow: /privatno/\nAllow: /privatno/javno\n",
    );
    expect(rules).not.toBeNull();
    expect(robotsAllows(rules ?? [], "/ispiti")).toBe(true);
    expect(robotsAllows(rules ?? [], "/privatno/x")).toBe(false);
    expect(robotsAllows(rules ?? [], "/privatno/javno")).toBe(true);
  });
  it("applies * rules, wildcards and end anchors", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /*.pdf$\nDisallow: /tajno\n") ?? [];
    expect(robotsAllows(rules, "/a/b.pdf")).toBe(false);
    expect(robotsAllows(rules, "/a/b.pdf?x=1")).toBe(true);
    expect(robotsAllows(rules, "/tajno/a")).toBe(false);
  });
  it("allows everything when the file has no matching group", () => {
    expect(robotsAllows(parseRobots("User-agent: Googlebot\nDisallow: /\n") ?? [], "/x")).toBe(
      true,
    );
  });
  it("ignores comments, blank lines and known records that do not limit paths", () => {
    const rules = parseRobots(
      "# x\n\nUser-agent: *\nCrawl-delay: 10\nDisallow: /a\nSitemap: https://a.test/s.xml\n",
    );
    expect(rules).toEqual([{ allow: false, path: "/a" }]);
  });
  it("compares paths after percent decoding and NFC (RFC 9309 §2.2.2)", () => {
    const rules =
      parseRobots("User-agent: *\nDisallow: /studiranje/\nDisallow: /zaštićeno/\n") ?? [];
    expect(robotsAllows(rules, "/%73tudiranje/akademski_zivot/nastava/ispiti")).toBe(false);
    expect(robotsAllows(rules, "/%73%74udiranje/x")).toBe(false);
    // new URL() gives the encoded form; lower-case hex and a decomposed rule are the same path.
    expect(robotsAllows(rules, new URL("https://a.test/zaštićeno/x").pathname)).toBe(false);
    expect(robotsAllows(rules, "/za%c5%a1ti%c4%87eno/x")).toBe(false);
    expect(robotsAllows(rules, "/zaštićeno/x")).toBe(false);
    const nfd = parseRobots("User-agent: *\nDisallow: /zaštićeno/\n") ?? [];
    expect(robotsAllows(nfd, new URL("https://a.test/zaštićeno/x").pathname)).toBe(false);
    // Reserved characters keep their escape: %2F is not a path separator.
    const slash = parseRobots("User-agent: *\nDisallow: /a/b\n") ?? [];
    expect(robotsAllows(slash, "/a%2Fb")).toBe(true);
    expect(robotsAllows(rules, "/ispiti")).toBe(true);
  });
  it("matches rule paths case-sensitively but fields and agents case-insensitively", () => {
    const rules = parseRobots("USER-AGENT: ducturarokovi\nDISALLOW: /Tajno\n") ?? [];
    expect(robotsAllows(rules, "/Tajno/a")).toBe(false);
    expect(robotsAllows(rules, "/tajno/a")).toBe(true);
  });
  it("does not take another agent's group as ours, nor an empty agent value", () => {
    const rules =
      parseRobots(
        "User-agent: D\nDisallow: /\n\nUser-agent: DucturaRokoviX\nDisallow: /\n\nUser-agent: *\nDisallow: /x\n",
      ) ?? [];
    expect(robotsAllows(rules, "/a")).toBe(true);
    expect(robotsAllows(rules, "/x")).toBe(false);
    const versioned = parseRobots("User-agent: DucturaRokovi/1\nDisallow: /a\n") ?? [];
    expect(robotsAllows(versioned, "/a")).toBe(false);
  });
  it("merges every group that names us and every * group", () => {
    const rules =
      parseRobots(
        "User-agent: *\nDisallow: /a\n\nUser-agent: Googlebot\nDisallow: /b\n\nUser-agent: *\nDisallow: /c\n",
      ) ?? [];
    expect(robotsAllows(rules, "/a")).toBe(false);
    expect(robotsAllows(rules, "/b")).toBe(true);
    expect(robotsAllows(rules, "/c")).toBe(false);
    const shared = parseRobots("User-agent: Googlebot\nUser-agent: DucturaRokovi\nDisallow: /d\n");
    expect(robotsAllows(shared ?? [], "/d")).toBe(false);
  });
  it("an empty Disallow allows all; the longer of Allow and Disallow wins; * and $", () => {
    expect(robotsAllows(parseRobots("User-agent: *\nDisallow:\n") ?? [], "/x")).toBe(true);
    const rules = parseRobots("User-agent: *\nAllow: /p\nDisallow: /p/q\nAllow: /*.html$\n") ?? [];
    expect(robotsAllows(rules, "/p/r")).toBe(true);
    expect(robotsAllows(rules, "/p/q/s")).toBe(false);
    expect(robotsAllows(rules, "/p/q/s.html")).toBe(true);
    expect(robotsAllows(rules, "/p/q/s.html?x")).toBe(false);
  });
  it("reads a file with a byte order mark", () => {
    expect(parseRobots("﻿User-agent: *\nDisallow: /a\n")).toEqual([{ allow: false, path: "/a" }]);
  });
  it("does not read a file with a line it does not understand (fail closed)", () => {
    // A misspelt rule, a line without a field, a rule outside any group.
    expect(parseRobots("User-agent: *\nDisalow: /\n")).toBeNull();
    expect(parseRobots("User-agent: *\nDisallow /\n")).toBeNull();
    expect(parseRobots("Disallow: /\nUser-agent: *\n")).toBeNull();
  });
});

describe("robots.txt: cases from the adversarial review before SRV#1257 v9", () => {
  it("keeps user-agent lines with a Sitemap or Crawl-delay between them in one group", () => {
    for (const between of ["Sitemap: https://x.test/s.xml", "Crawl-delay: 10"]) {
      const rules = parseRobots(
        `User-agent: DucturaRokovi\n${between}\nUser-agent: Other\nDisallow: /\n`,
      );
      expect(robotsAllows(rules ?? [], "/a"), between).toBe(false);
    }
  });

  it("does not read a path rule that starts with neither / nor * (fail closed)", () => {
    expect(parseRobots("User-agent: *\nDisallow: private\n")).toBeNull();
    expect(parseRobots("User-agent: *\nDisallow: *.pdf\n")).not.toBeNull();
  });

  it("compares a raw blank in a rule with the escape a URL carries", () => {
    const rules = parseRobots("User-agent: *\nDisallow: /a b\n") ?? [];
    expect(robotsAllows(rules, "/a%20b")).toBe(false);
  });

  it("keeps an empty query, so a rule ending in ? applies", async () => {
    const { fetcher, log } = setup({
      "https://q.test/robots.txt": { status: 200, body: "User-agent: *\nDisallow: /a?\n" },
      "https://q.test/a?": { status: 200, body: "x" },
      "https://q.test/a": { status: 200, body: "x" },
    });
    expect((await fetcher.get("https://q.test/a?")).ok).toBe(false);
    expect((await fetcher.get("https://q.test/a")).ok).toBe(true);
    expect(log.map((r) => r.url)).not.toContain("https://q.test/a?");
  });

  it("keeps one interval for every host of a domain", async () => {
    expect(domainOf("www.fpz.unizg.hr")).toBe("unizg.hr");
    expect(domainOf("WWW.ERF.UNIZG.HR.")).toBe("unizg.hr");
    const { fetcher, log } = setup({
      "https://www.erf.unizg.hr/1": { status: 200, body: "1" },
      "https://www.fpz.unizg.hr/1": { status: 200, body: "2" },
    });
    await fetcher.get("https://www.erf.unizg.hr/1");
    await fetcher.get("https://www.fpz.unizg.hr/1");
    const times = log.map((r) => r.at);
    for (let i = 1; i < times.length; i += 1) {
      expect((times[i] ?? 0) - (times[i - 1] ?? 0)).toBeGreaterThanOrEqual(5_000);
    }
  });
});

describe("createFetcher", () => {
  it("waits five seconds between requests to one domain, not between domains", async () => {
    const { fetcher, log } = setup({
      "https://a.test/1": { status: 200, body: "1" },
      "https://a.test/2": { status: 200, body: "2" },
      "https://b.test/1": { status: 200, body: "3" },
    });
    await fetcher.get("https://a.test/1");
    await fetcher.get("https://a.test/2");
    await fetcher.get("https://b.test/1");
    const a = log.filter((r) => r.url.startsWith("https://a.test"));
    expect(a.map((r) => r.at - (a[0]?.at ?? 0))).toEqual([0, 5_000, 10_000]);
    expect(log.every((r) => r.ua === "DucturaRokovi/1")).toBe(true);
  });

  it("does not request a path robots.txt forbids", async () => {
    const { fetcher, log } = setup({
      "https://a.test/robots.txt": { status: 200, body: "User-agent: *\nDisallow: /zabranjeno\n" },
      "https://a.test/zabranjeno": { status: 200, body: "x" },
    });
    expect(await fetcher.get("https://a.test/zabranjeno")).toMatchObject({
      ok: false,
      code: "ROBOTS_DISALLOW",
    });
    expect(log.map((r) => r.url)).toEqual(["https://a.test/robots.txt"]);
  });

  it("does not request a forbidden path written with escapes or Croatian letters", async () => {
    const { fetcher, log } = setup({
      "https://a.test/robots.txt": {
        status: 200,
        body: "User-agent: *\nDisallow: /studiranje/\nDisallow: /zaštićeno/\n",
      },
    });
    for (const url of [
      "https://a.test/%73tudiranje/akademski_zivot/nastava/ispiti",
      "https://a.test/zaštićeno/kalendar.pdf",
      "https://a.test/za%c5%a1ti%c4%87eno/kalendar.pdf",
    ]) {
      expect(await fetcher.get(url)).toMatchObject({ ok: false, code: "ROBOTS_DISALLOW" });
    }
    expect(log.map((r) => r.url)).toEqual(["https://a.test/robots.txt"]);
  });

  it("refuses every path of a host whose robots.txt cannot be read", async () => {
    const { fetcher, log } = setup({
      "https://a.test/robots.txt": { status: 200, body: "User-agent: *\nDisalow: /\n" },
      "https://a.test/x": { status: 200, body: "x" },
    });
    expect(await fetcher.get("https://a.test/x")).toMatchObject({
      ok: false,
      code: "ROBOTS_DISALLOW",
      detail: "robots.txt nije čitljiv: https://a.test/x",
    });
    expect(log.map((r) => r.url)).toEqual(["https://a.test/robots.txt"]);
  });

  it("treats a server error on robots.txt as a refusal, a 404 as permission", async () => {
    const down = setup({
      "https://a.test/robots.txt": { status: 503 },
      "https://a.test/x": { status: 200, body: "x" },
    });
    expect(await down.fetcher.get("https://a.test/x")).toMatchObject({
      ok: false,
      code: "ROBOTS_DISALLOW",
    });
    const none = setup({ "https://a.test/x": { status: 200, body: "x" } });
    expect(await none.fetcher.get("https://a.test/x")).toMatchObject({ ok: true });
  });

  it("returns the sha256 of the bytes and refuses http and non-200 answers", async () => {
    const { fetcher } = setup({
      "https://a.test/x": { status: 200, body: "abc" },
      "https://a.test/gone": { status: 410 },
    });
    const ok = await fetcher.get("https://a.test/x");
    expect(ok.ok && ok.source.sha256).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(await fetcher.get("https://a.test/gone")).toMatchObject({
      ok: false,
      code: "HTTP_STATUS",
    });
    expect(await fetcher.get("http://a.test/x")).toMatchObject({ ok: false, code: "NOT_HTTPS" });
  });

  it("keeps the timeout running while the body is read", async () => {
    vi.useFakeTimers();
    try {
      const fetchFn: FetchFn = async (url, init) => ({
        status: url.endsWith("/robots.txt") ? 404 : 200,
        arrayBuffer: () =>
          url.endsWith("/robots.txt")
            ? Promise.resolve(new ArrayBuffer(0))
            : new Promise<ArrayBuffer>((_resolve, reject) => {
                init.signal.addEventListener("abort", () => reject(new Error("aborted")));
              }),
      });
      const fetcher = createFetcher({
        fetchFn,
        now: () => Date.now(),
        sleep: async () => undefined,
      });
      const pending = fetcher.get("https://a.test/x");
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await pending).toMatchObject({ ok: false, code: "NETWORK" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops reading a body that exceeds the limit and cancels the stream", async () => {
    let cancelled = false;
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(400));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchFn: FetchFn = async (url) =>
      url.endsWith("/robots.txt")
        ? { status: 404, arrayBuffer: async () => new ArrayBuffer(0) }
        : {
            status: 200,
            body: stream,
            arrayBuffer: async () => {
              throw new Error("whole body must not be buffered");
            },
          };
    const fetcher = createFetcher({
      fetchFn,
      now: () => Date.now(),
      sleep: async () => undefined,
      maxBytes: 1_000,
    });
    expect(await fetcher.get("https://a.test/big")).toMatchObject({
      ok: false,
      code: "TOO_LARGE",
    });
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  it("reads a streamed body within the limit", async () => {
    const fetchFn: FetchFn = async (url) => ({
      status: url.endsWith("/robots.txt") ? 404 : 200,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("ab"));
          controller.enqueue(new TextEncoder().encode("c"));
          controller.close();
        },
      }),
      arrayBuffer: async () => new ArrayBuffer(0),
    });
    const fetcher = createFetcher({ fetchFn, now: () => Date.now(), sleep: async () => undefined });
    const result = await fetcher.get("https://a.test/x");
    expect(result.ok && result.source.sha256).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});
