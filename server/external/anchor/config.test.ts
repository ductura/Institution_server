import { describe, expect, it } from "vitest";

import {
  anchorUrl,
  MAX_ANCHOR_URL_LENGTH,
  MAX_ANCHOR_VKEY_LENGTH,
  MAX_ANCHOR_WITNESSES,
  parseAnchorConfig,
  type AnchorConfigInput,
  type AnchorConfigResult,
} from "./config.ts";

const PUBLISH = "https://anchor.invalid/checkpoints";
const WITNESS_URL = "https://witness.invalid/w1";

const input = (over: Partial<AnchorConfigInput> = {}): AnchorConfigInput => ({
  publishUrl: undefined,
  publishToken: undefined,
  witnesses: undefined,
  ...over,
});
const witness = (n: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  vkey: `witness-${n}.invalid+0123abcd+AQIDBA==`,
  url: `https://witness.invalid/w${n}`,
  ...over,
});
const witnessesText = (list: unknown): string => JSON.stringify(list);

const problemsOf = (result: AnchorConfigResult): string[] =>
  result.status === "invalid" ? result.problems : [];

describe("parseAnchorConfig: off", () => {
  it("is off when nothing is set", () => {
    expect(parseAnchorConfig(input())).toEqual({ status: "off" });
  });

  it("is off when the values are blank", () => {
    expect(
      parseAnchorConfig(input({ publishUrl: "  ", publishToken: "\n", witnesses: "\t" })),
    ).toEqual({ status: "off" });
  });
});

describe("parseAnchorConfig: destination", () => {
  it("refuses witnesses without a publish URL", () => {
    const result = parseAnchorConfig(input({ witnesses: witnessesText([witness(1)]) }));
    expect(result).toEqual({ status: "invalid", problems: ["witnesses_without_destination"] });
  });

  it("refuses a token without a publish URL, without echoing it", () => {
    const token = "secret-token-value";
    const result = parseAnchorConfig(input({ publishToken: token }));
    expect(result).toEqual({ status: "invalid", problems: ["publish_token_invalid"] });
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it("reports both problems when witnesses and a token lack a destination", () => {
    const result = parseAnchorConfig(
      input({ publishToken: "abc", witnesses: witnessesText([witness(1)]) }),
    );
    expect(problemsOf(result)).toEqual(["witnesses_without_destination", "publish_token_invalid"]);
  });

  it("accepts a bare destination", () => {
    expect(parseAnchorConfig(input({ publishUrl: PUBLISH }))).toEqual({
      status: "on",
      config: { publishUrl: PUBLISH, publishToken: null, witnesses: [] },
    });
  });

  it("strips the trailing slash of the destination", () => {
    const result = parseAnchorConfig(input({ publishUrl: `${PUBLISH}///` }));
    expect(result.status === "on" && result.config.publishUrl).toBe(PUBLISH);
  });

  const refused: [string, string][] = [
    ["an http URL", "http://anchor.invalid/checkpoints"],
    ["userinfo", "https://user:pw@anchor.invalid/checkpoints"],
    ["a user only", "https://user@anchor.invalid/checkpoints"],
    ["a query", "https://anchor.invalid/checkpoints?a=1"],
    ["an empty query", "https://anchor.invalid/checkpoints?"],
    ["a fragment", "https://anchor.invalid/checkpoints#x"],
    ["an empty fragment", "https://anchor.invalid/checkpoints#"],
    ["a relative URL", "/checkpoints"],
    ["not a URL", "not a url"],
  ];
  it.each(refused)("refuses %s without echoing it", (_label, url) => {
    const result = parseAnchorConfig(input({ publishUrl: url }));
    expect(result).toEqual({ status: "invalid", problems: ["publish_url_invalid"] });
    expect(JSON.stringify(result)).not.toContain(url);
  });
});

describe("parseAnchorConfig: token", () => {
  it("keeps a valid token", () => {
    const token = "Abc123._~+/=-xyz";
    const result = parseAnchorConfig(input({ publishUrl: PUBLISH, publishToken: token }));
    expect(result.status === "on" && result.config.publishToken).toBe(token);
  });

  it("treats a blank token as none", () => {
    const result = parseAnchorConfig(input({ publishUrl: PUBLISH, publishToken: "  " }));
    expect(result.status === "on" && result.config.publishToken).toBeNull();
  });

  const bad = ["has space", "semi;colon", 'quote"', "new\nline", "café", "a".repeat(4097)];
  it.each(bad)("refuses a token outside the charset or length (%#)", (token) => {
    const result = parseAnchorConfig(input({ publishUrl: PUBLISH, publishToken: token }));
    expect(result).toEqual({ status: "invalid", problems: ["publish_token_invalid"] });
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it("accepts a token of 4096 characters", () => {
    const result = parseAnchorConfig(
      input({ publishUrl: PUBLISH, publishToken: "a".repeat(4096) }),
    );
    expect(result.status).toBe("on");
  });
});

describe("parseAnchorConfig: witnesses", () => {
  const parse = (witnesses: string): AnchorConfigResult =>
    parseAnchorConfig(input({ publishUrl: PUBLISH, witnesses }));

  it("builds a witness named by the part of the vkey before the first plus", () => {
    const result = parse(
      witnessesText([witness(1), witness(2, { url: "https://witness.invalid/w2/" })]),
    );
    expect(result).toEqual({
      status: "on",
      config: {
        publishUrl: PUBLISH,
        publishToken: null,
        witnesses: [
          {
            name: "witness-1.invalid",
            vkey: "witness-1.invalid+0123abcd+AQIDBA==",
            url: WITNESS_URL,
          },
          {
            name: "witness-2.invalid",
            vkey: "witness-2.invalid+0123abcd+AQIDBA==",
            url: "https://witness.invalid/w2",
          },
        ],
      },
    });
  });

  it("accepts an empty list", () => {
    const result = parse("[]");
    expect(result.status === "on" && result.config.witnesses).toEqual([]);
  });

  it("accepts exactly the maximum number of witnesses", () => {
    const list = Array.from({ length: MAX_ANCHOR_WITNESSES }, (_v, i) => witness(i));
    const result = parse(witnessesText(list));
    expect(result.status === "on" && result.config.witnesses).toHaveLength(MAX_ANCHOR_WITNESSES);
  });

  const invalid: [string, string][] = [
    ["not JSON", "{not json"],
    ["a JSON object", witnessesText({ vkey: "a+b", url: WITNESS_URL })],
    ["a JSON string", '"text"'],
    ["null", "null"],
    [
      "more than the maximum entries",
      witnessesText(Array.from({ length: MAX_ANCHOR_WITNESSES + 1 }, (_v, i) => witness(i))),
    ],
    ["an entry that is not an object", witnessesText(["x"])],
    ["a null entry", witnessesText([null])],
    ["an array entry", witnessesText([[]])],
    ["an extra key", witnessesText([witness(1, { extra: 1 })])],
    ["a missing url", witnessesText([{ vkey: "witness-1.invalid+aa+bb" }])],
    ["a missing vkey", witnessesText([{ url: WITNESS_URL }])],
    ["a non-string vkey", witnessesText([witness(1, { vkey: 7 })])],
    [
      "an overlong vkey",
      witnessesText([witness(1, { vkey: "a".repeat(MAX_ANCHOR_VKEY_LENGTH + 1) })]),
    ],
    ["an empty name", witnessesText([witness(1, { vkey: "+aa+bb" })])],
    ["a name with whitespace", witnessesText([witness(1, { vkey: "a b+aa+bb" })])],
    ["an overlong list text", `[${" ".repeat(8 * 1024)}]`],
  ];
  it.each(invalid)("refuses %s as witnesses_invalid", (_label, text) => {
    const result = parse(text);
    expect(result).toEqual({ status: "invalid", problems: ["witnesses_invalid"] });
    expect(JSON.stringify(result)).not.toContain("witness.invalid");
  });

  const badUrls: [string, unknown][] = [
    ["an http URL", "http://witness.invalid/w1"],
    ["userinfo", "https://user:pw@witness.invalid/w1"],
    ["a query", "https://witness.invalid/w1?x=1"],
    ["a fragment", "https://witness.invalid/w1#x"],
    ["not a URL", "nope"],
    ["a non-string", 5],
  ];
  it.each(badUrls)("refuses %s as witness_url_invalid", (_label, url) => {
    const result = parse(witnessesText([witness(1, { url })]));
    expect(result).toEqual({ status: "invalid", problems: ["witness_url_invalid"] });
    expect(JSON.stringify(result)).not.toContain("witness.invalid");
  });

  it("refuses a repeated witness name", () => {
    const result = parse(
      witnessesText([witness(1), witness(1, { vkey: "witness-1.invalid+other+key" })]),
    );
    expect(result).toEqual({ status: "invalid", problems: ["witness_name_repeated"] });
  });

  it("collects destination and witness problems together", () => {
    const result = parseAnchorConfig(
      input({ publishUrl: "http://anchor.invalid", publishToken: "bad token", witnesses: "[" }),
    );
    expect(problemsOf(result)).toEqual([
      "publish_url_invalid",
      "publish_token_invalid",
      "witnesses_invalid",
    ]);
  });
});

describe("anchorUrl", () => {
  it("returns origin and path without the trailing slash", () => {
    expect(anchorUrl("https://anchor.invalid")).toBe("https://anchor.invalid");
    expect(anchorUrl("https://anchor.invalid/")).toBe("https://anchor.invalid");
    expect(anchorUrl("https://anchor.invalid/a/b/")).toBe("https://anchor.invalid/a/b");
  });

  it("normalises host case and drops the default port", () => {
    expect(anchorUrl("https://ANCHOR.invalid:443/x")).toBe("https://anchor.invalid/x");
    expect(anchorUrl("https://anchor.invalid:8443/x")).toBe("https://anchor.invalid:8443/x");
  });

  it("refuses non-strings", () => {
    for (const value of [undefined, null, 1, {}, ["https://anchor.invalid"]]) {
      expect(anchorUrl(value)).toBeNull();
    }
  });

  it("refuses other schemes", () => {
    for (const value of ["http://anchor.invalid", "ftp://anchor.invalid", "javascript:alert(1)"]) {
      expect(anchorUrl(value)).toBeNull();
    }
  });

  it("refuses an URL longer than the maximum", () => {
    const prefix = "https://anchor.invalid/";
    const long = prefix + "a".repeat(MAX_ANCHOR_URL_LENGTH - prefix.length + 1);
    expect(anchorUrl(long)).toBeNull();
    expect(anchorUrl(long.slice(0, MAX_ANCHOR_URL_LENGTH))).not.toBeNull();
  });

  it("refuses an empty query or fragment marker", () => {
    expect(anchorUrl("https://anchor.invalid/x?")).toBeNull();
    expect(anchorUrl("https://anchor.invalid/x#")).toBeNull();
  });
});
