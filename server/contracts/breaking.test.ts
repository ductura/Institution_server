import { describe, expect, it } from "vitest";

import { openapiDocument } from "../../scripts/index.ts";
import { breakingChanges } from "./breaking.ts";
import { API_VERSION } from "./version.ts";

type Obj = Record<string, unknown>;

/** The object under a chain of keys; a missing one fails the test instead of passing quietly. */
function node(value: unknown, ...keys: string[]): Obj {
  const found = keys.reduce<unknown>((v, k) => (v as Obj | undefined)?.[k], value);
  if (typeof found !== "object" || found === null || Array.isArray(found))
    throw new Error(`no object at ${keys.join(".")}`);
  return found as Obj;
}

function list(value: unknown, ...keys: string[]): unknown[] {
  const found = keys.reduce<unknown>((v, k) => (v as Obj | undefined)?.[k], value);
  if (!Array.isArray(found)) throw new Error(`no array at ${keys.join(".")}`);
  return found;
}

// Versions relative to the published one (API_VERSION), so raising it keeps every case.
const [MAJOR, MINOR, PATCH] = API_VERSION.split(".").map(Number) as [number, number, number];
const BASE = `${MAJOR}.${MINOR}.${PATCH}`;
const PATCH_UP = `${MAJOR}.${MINOR}.${PATCH + 1}`;
const MINOR_UP = `${MAJOR}.${MINOR + 1}.0`;
const MINOR_UP_TWICE = `${MAJOR}.${MINOR + 2}.0`;

// Every case starts from the real v1 document, changes one thing and raises the
// minor version, so only the change itself can be reported.
function changed(edit: (doc: Obj) => void, version = MINOR_UP): Obj {
  const doc = structuredClone(openapiDocument()) as Obj;
  node(doc, "info").version = version;
  edit(doc);
  return doc;
}

const HEALTH = "/api/v1/health";
const READY = "/api/v1/ready";
const LOCALE = "/api/v1/profile/interface-locale";
const STATUS = "/api/v1/status";
const LOGIN = "/api/v1/auth/login";
const BACKCHANNEL = "/api/v1/auth/backchannel-logout";
const JSON_TYPE = "application/json";
const FORM_TYPE = "application/x-www-form-urlencoded";

// JSON pointers as the guard prints them ("/" inside a key is written "~1").
const OK = "responses/200/content/application~1json/schema";
const JSON_BODY = "requestBody/content/application~1json/schema";
const FORM_BODY = "requestBody/content/application~1x-www-form-urlencoded/schema";
const RETURN_TO = "parameters/query:returnTo";
const TOKEN = `${FORM_BODY}/properties/logout_token`;
const LOCALE_FIELD = `${JSON_BODY}/properties/locale`;

const paths = (d: Obj) => node(d, "paths");
const op = (d: Obj, path: string, method = "get") => node(d, "paths", path, method);
const responses = (d: Obj, path: string, method = "get") => node(op(d, path, method), "responses");
const ok = (d: Obj, path: string) =>
  node(responses(d, path), "200", "content", JSON_TYPE, "schema");
const okProps = (d: Obj, path: string) => node(ok(d, path), "properties");
const localeBody = (d: Obj) =>
  node(op(d, LOCALE, "post"), "requestBody", "content", JSON_TYPE, "schema");
const loginQuery = (d: Obj) => list(op(d, LOGIN), "parameters");
const returnTo = (d: Obj) => node(loginQuery(d), "0");
const formBody = (d: Obj) =>
  node(op(d, BACKCHANNEL, "post"), "requestBody", "content", FORM_TYPE, "schema");
const token = (d: Obj) => node(formBody(d), "properties", "logout_token");
const limit = (d: Obj, by: number) => {
  const post = op(d, LOCALE, "post");
  post["x-max-body-bytes"] = (post["x-max-body-bytes"] as number) + by;
};
const addRoute = (d: Obj) => (paths(d)["/api/v1/made-up"] = structuredClone(paths(d)[HEALTH]));
const str = { type: "string" };
const hr = { const: "hr", type: "string" };
const en = { const: "en", type: "string" };
const de = { const: "de", type: "string" };

// [class, edit, expected problems]. Closed by default: every difference in an
// existing route is reported, whether or not it would narrow or widen.
const BREAKING: [string, (d: Obj) => void, string[]][] = [
  // Findings of rounds 1 and 2 (codex 9455ad26, cxcrs10 and cxcqs10 on 44f05e18 and 8e0946a6)
  [
    "round 2: response format date-time becomes uri",
    (d) => (node(okProps(d, STATUS), "checkedAt").format = "uri"),
    [`GET ${STATUS} ${OK}/properties/checkedAt/format: changed`],
  ],
  [
    "round 2: old request alternatives wrapped in a nested anyOf with maxLength",
    (d) =>
      (node(localeBody(d), "properties").locale = {
        anyOf: [{ anyOf: [hr, en], maxLength: 1 }, de],
      }),
    [
      `POST ${LOCALE} ${LOCALE_FIELD}/anyOf/0/anyOf: added`,
      `POST ${LOCALE} ${LOCALE_FIELD}/anyOf/0/const: removed`,
      `POST ${LOCALE} ${LOCALE_FIELD}/anyOf/0/maxLength: added`,
      `POST ${LOCALE} ${LOCALE_FIELD}/anyOf/0/type: removed`,
      `POST ${LOCALE} ${LOCALE_FIELD}/anyOf/1/const: changed`,
    ],
  ],
  [
    "round 2: maxLength beside anyOf only in the new document",
    (d) =>
      (node(formBody(d), "properties").logout_token = {
        anyOf: [{ type: "string", minLength: 1 }, { type: "null" }],
        maxLength: 3,
      }),
    [
      `POST ${BACKCHANNEL} ${TOKEN}/anyOf: added`,
      `POST ${BACKCHANNEL} ${TOKEN}/maxLength: added`,
      `POST ${BACKCHANNEL} ${TOKEN}/minLength: removed`,
      `POST ${BACKCHANNEL} ${TOKEN}/type: removed`,
    ],
  ],
  [
    "round 1: request extra fields narrowed to a string",
    (d) => (formBody(d).additionalProperties = str),
    [`POST ${BACKCHANNEL} ${FORM_BODY}/additionalProperties: added`],
  ],
  [
    "round 1: request extra fields narrowed to a short string",
    (d) => (formBody(d).additionalProperties = { type: "string", maxLength: 1 }),
    [`POST ${BACKCHANNEL} ${FORM_BODY}/additionalProperties: added`],
  ],
  [
    "round 1: new constrained field in an open request",
    (d) => (node(formBody(d), "properties").extra = { type: "string", maxLength: 1 }),
    [`POST ${BACKCHANNEL} ${FORM_BODY}/properties/extra: field added`],
  ],
  [
    "round 1: request minProperties added",
    (d) => (formBody(d).minProperties = 2),
    [`POST ${BACKCHANNEL} ${FORM_BODY}/minProperties: added`],
  ],
  [
    "round 1: request maxProperties added",
    (d) => (formBody(d).maxProperties = 1),
    [`POST ${BACKCHANNEL} ${FORM_BODY}/maxProperties: added`],
  ],
  // Routes
  ["route removed", (d) => delete paths(d)[HEALTH], [`GET ${HEALTH}: route removed`]],
  ["method removed", (d) => delete node(paths(d), LOCALE).post, [`POST ${LOCALE}: route removed`]],
  [
    "operationId changed",
    (d) => (op(d, HEALTH).operationId = "platform.alive.get"),
    [`GET ${HEALTH} operationId: changed`],
  ],
  [
    "access changed",
    (d) => (op(d, HEALTH)["x-access"] = "signed_in"),
    [`GET ${HEALTH} x-access: changed`],
  ],
  [
    "inventory path written the Windows way",
    (d) =>
      (op(d, HEALTH)["x-inventory"] = String(op(d, HEALTH)["x-inventory"]).replaceAll("/", "\\")),
    [`GET ${HEALTH} x-inventory: changed`],
  ],
  [
    "path-level parameters added",
    (d) => (node(paths(d), HEALTH).parameters = [{ name: "x", in: "query", schema: str }]),
    [`${HEALTH} parameters: added`],
  ],
  [
    "document fallback changed",
    (d) => (node(d, "x-fallback").status = 410),
    ["x-fallback: changed"],
  ],
  // Parameters
  [
    "parameter removed",
    (d) => loginQuery(d).pop(),
    [`GET ${LOGIN} ${RETURN_TO}: parameter removed`],
  ],
  [
    "parameter became required",
    (d) => (returnTo(d).required = true),
    [`GET ${LOGIN} ${RETURN_TO}/required: changed`],
  ],
  [
    "new required parameter",
    (d) => loginQuery(d).push({ name: "x", in: "query", required: true, schema: str }),
    [`GET ${LOGIN} parameters/query:x: parameter added`],
  ],
  [
    "new optional parameter",
    (d) => loginQuery(d).push({ name: "x", in: "query", required: false, schema: str }),
    [`GET ${LOGIN} parameters/query:x: parameter added`],
  ],
  [
    "parameter type changed",
    (d) => (node(returnTo(d), "schema").type = "number"),
    [`GET ${LOGIN} ${RETURN_TO}/schema/type: changed`],
  ],
  [
    "parameter serialization added",
    (d) => (returnTo(d).style = "form"),
    [`GET ${LOGIN} ${RETURN_TO}/style: added`],
  ],
  // Request body
  [
    "request body added",
    (d) =>
      (op(d, HEALTH).requestBody = {
        required: true,
        content: { [JSON_TYPE]: { schema: { type: "object" } } },
      }),
    [`GET ${HEALTH} requestBody: added`],
  ],
  [
    "request body removed",
    (d) => delete op(d, LOCALE, "post").requestBody,
    [`POST ${LOCALE} requestBody: removed`],
  ],
  [
    "request body became optional",
    (d) => (node(op(d, LOCALE, "post"), "requestBody").required = false),
    [`POST ${LOCALE} requestBody/required: changed`],
  ],
  [
    "content type replaced",
    (d) => {
      const c = node(op(d, LOCALE, "post"), "requestBody", "content");
      c["text/plain"] = c[JSON_TYPE];
      delete c[JSON_TYPE];
    },
    [
      `POST ${LOCALE} requestBody/content/application~1json: removed`,
      `POST ${LOCALE} requestBody/content/text~1plain: added`,
    ],
  ],
  [
    "media type encoding added",
    (d) =>
      (node(op(d, BACKCHANNEL, "post"), "requestBody", "content", FORM_TYPE).encoding = {
        logout_token: { contentType: "text/plain" },
      }),
    [`POST ${BACKCHANNEL} requestBody/content/application~1x-www-form-urlencoded/encoding: added`],
  ],
  ["body limit lowered", (d) => limit(d, -1), [`POST ${LOCALE} x-max-body-bytes: changed`]],
  ["body limit raised", (d) => limit(d, 1), [`POST ${LOCALE} x-max-body-bytes: changed`]],
  [
    "new required request field",
    (d) => {
      node(localeBody(d), "properties").theme = str;
      list(localeBody(d), "required").push("theme");
    },
    [
      `POST ${LOCALE} ${JSON_BODY}/properties/theme: field added`,
      `POST ${LOCALE} ${JSON_BODY}/required: changed`,
    ],
  ],
  [
    "field removed from a closed request",
    (d) => {
      delete node(localeBody(d), "properties").locale;
      localeBody(d).required = [];
    },
    [
      `POST ${LOCALE} ${LOCALE_FIELD}: field removed`,
      `POST ${LOCALE} ${JSON_BODY}/required: changed`,
    ],
  ],
  [
    "field removed from an open request",
    (d) => {
      delete node(formBody(d), "properties").logout_token;
      formBody(d).required = [];
    },
    [
      `POST ${BACKCHANNEL} ${TOKEN}: field removed`,
      `POST ${BACKCHANNEL} ${FORM_BODY}/required: changed`,
    ],
  ],
  [
    "request closed to extra fields",
    (d) => (formBody(d).additionalProperties = false),
    [`POST ${BACKCHANNEL} ${FORM_BODY}/additionalProperties: added`],
  ],
  [
    "request extra fields declared as anything",
    (d) => (formBody(d).additionalProperties = {}),
    [`POST ${BACKCHANNEL} ${FORM_BODY}/additionalProperties: added`],
  ],
  [
    "request closed object opened",
    (d) => delete localeBody(d).additionalProperties,
    [`POST ${LOCALE} ${JSON_BODY}/additionalProperties: removed`],
  ],
  [
    "new unconstrained field in an open request",
    (d) => (node(formBody(d), "properties").extra = {}),
    [`POST ${BACKCHANNEL} ${FORM_BODY}/properties/extra: field added`],
  ],
  [
    "new optional field and a closed object in the same change",
    (d) => {
      formBody(d).additionalProperties = false;
      node(formBody(d), "properties").extra = str;
    },
    [
      `POST ${BACKCHANNEL} ${FORM_BODY}/additionalProperties: added`,
      `POST ${BACKCHANNEL} ${FORM_BODY}/properties/extra: field added`,
    ],
  ],
  [
    "request minLength raised",
    (d) => (token(d).minLength = 2),
    [`POST ${BACKCHANNEL} ${TOKEN}/minLength: changed`],
  ],
  [
    "request minLength lowered",
    (d) => (token(d).minLength = 0),
    [`POST ${BACKCHANNEL} ${TOKEN}/minLength: changed`],
  ],
  [
    "request maxLength added",
    (d) => (token(d).maxLength = 10),
    [`POST ${BACKCHANNEL} ${TOKEN}/maxLength: added`],
  ],
  [
    "request format added",
    (d) => (token(d).format = "uuid"),
    [`POST ${BACKCHANNEL} ${TOKEN}/format: added`],
  ],
  [
    "request enum added",
    (d) => (token(d).enum = ["a"]),
    [`POST ${BACKCHANNEL} ${TOKEN}/enum: added`],
  ],
  [
    "request multipleOf added",
    (d) => (token(d).multipleOf = 2),
    [`POST ${BACKCHANNEL} ${TOKEN}/multipleOf: added`],
  ],
  [
    "request allOf added",
    (d) => (token(d).allOf = [{ maxLength: 3 }]),
    [`POST ${BACKCHANNEL} ${TOKEN}/allOf: added`],
  ],
  [
    "request not added",
    (d) => (token(d).not = { const: "x" }),
    [`POST ${BACKCHANNEL} ${TOKEN}/not: added`],
  ],
  [
    "request patternProperties added",
    (d) => (formBody(d).patternProperties = { "^x": str }),
    [`POST ${BACKCHANNEL} ${FORM_BODY}/patternProperties: added`],
  ],
  [
    "request accepts a new value",
    (d) => list(localeBody(d), "properties", "locale", "anyOf").push(de),
    [`POST ${LOCALE} ${LOCALE_FIELD}/anyOf: changed`],
  ],
  [
    "request no longer accepts a value",
    (d) => list(localeBody(d), "properties", "locale", "anyOf").pop(),
    [`POST ${LOCALE} ${LOCALE_FIELD}/anyOf: changed`],
  ],
  [
    "anyOf becomes oneOf with the same alternatives",
    (d) => {
      const locale = node(localeBody(d), "properties", "locale");
      locale.oneOf = locale.anyOf;
      delete locale.anyOf;
    },
    [
      `POST ${LOCALE} ${LOCALE_FIELD}/anyOf: removed`,
      `POST ${LOCALE} ${LOCALE_FIELD}/oneOf: added`,
    ],
  ],
  // Success responses
  [
    "success status removed",
    (d) => delete responses(d, HEALTH)["200"],
    [`GET ${HEALTH} responses/200: removed`],
  ],
  [
    "success body removed",
    (d) => delete node(responses(d, HEALTH), "200").content,
    [`GET ${HEALTH} responses/200/content: removed`],
  ],
  [
    "response field removed",
    (d) => {
      delete okProps(d, HEALTH).status;
      ok(d, HEALTH).required = [];
    },
    [
      `GET ${HEALTH} ${OK}/properties/status: field removed`,
      `GET ${HEALTH} ${OK}/required: changed`,
    ],
  ],
  [
    "response field became optional",
    (d) => (ok(d, HEALTH).required = []),
    [`GET ${HEALTH} ${OK}/required: changed`],
  ],
  [
    "new required response field",
    (d) => {
      okProps(d, HEALTH).uptime = { type: "number" };
      list(ok(d, HEALTH), "required").push("uptime");
    },
    [`GET ${HEALTH} ${OK}/properties/uptime: field added`, `GET ${HEALTH} ${OK}/required: changed`],
  ],
  [
    "response type changed",
    (d) => (okProps(d, STATUS).checkedAt = { type: "number" }),
    [
      `GET ${STATUS} ${OK}/properties/checkedAt/format: removed`,
      `GET ${STATUS} ${OK}/properties/checkedAt/maxLength: removed`,
      `GET ${STATUS} ${OK}/properties/checkedAt/type: changed`,
    ],
  ],
  [
    "response const changed",
    (d) => (node(okProps(d, HEALTH), "status").const = "alive"),
    [`GET ${HEALTH} ${OK}/properties/status/const: changed`],
  ],
  [
    "new value in a response",
    (d) => list(okProps(d, LOCALE), "locale", "anyOf").push(de),
    [`GET ${LOCALE} ${OK}/properties/locale/anyOf: changed`],
  ],
  [
    "response header removed",
    (d) => (node(responses(d, LOGIN), "303").headers = {}),
    [
      `GET ${LOGIN} responses/303/headers/location: removed`,
      `GET ${LOGIN} responses/303/headers/set-cookie: removed`,
    ],
  ],
  [
    "response maxLength changed",
    (d) => (node(okProps(d, STATUS), "checkedAt").maxLength = 30),
    [`GET ${STATUS} ${OK}/properties/checkedAt/maxLength: changed`],
  ],
  [
    "new success status",
    (d) => (responses(d, HEALTH)["204"] = { description: "x" }),
    [`GET ${HEALTH} responses/204: added`],
  ],
  // Errors are part of the route too
  [
    "error status removed",
    (d) => delete responses(d, LOCALE)["503"],
    [`GET ${LOCALE} responses/503: removed`],
  ],
  [
    "new error status",
    (d) => (responses(d, LOCALE)["409"] = { description: "conflict" }),
    [`GET ${LOCALE} responses/409: added`],
  ],
];

// The control characters and look-alike spaces of an input are never trimmed or folded.
const SPACES: [string, string, string][] = [
  ["CRLF", "\r\n", "\\u000d\\u000a"],
  ["tab", "\t", "\\u0009"],
  ["NBSP", String.fromCharCode(0xa0), "\\u00a0"],
  ["DEL", String.fromCharCode(0x7f), "\\u007f"],
];

// The explicit list of safe changes; nothing else passes.
const SAFE: [string, (d: Obj) => void][] = [
  ["new route", addRoute],
  [
    "new method on an existing path",
    (d) => (node(paths(d), HEALTH).post = structuredClone(op(d, HEALTH))),
  ],
  ["new optional response field", (d) => (okProps(d, HEALTH).uptime = { type: "number" })],
  [
    "new optional nested response field",
    (d) => (node(okProps(d, READY), "capabilities", "properties").cache = { type: "boolean" }),
  ],
  [
    "new optional field in a closed request",
    (d) => (node(localeBody(d), "properties").theme = str),
  ],
  ["schema description added", (d) => (token(d).description = "opaque\r\n\tlogout token ")],
  ["schema title added", (d) => (token(d).title = "token")],
  ["schema example added", (d) => (token(d).example = "abc")],
  ["schema examples added", (d) => (token(d).examples = ["abc"])],
  [
    "description inside an alternative",
    (d) =>
      (node(list(localeBody(d), "properties", "locale", "anyOf"), "0").description = "Croatian"),
  ],
  ["operation description added", (d) => (op(d, HEALTH).description = "liveness")],
  [
    "response description changed",
    (d) => (node(responses(d, LOCALE), "403").description = "forbidden, made_up"),
  ],
  ["parameter description added", (d) => (returnTo(d).description = "where to go after sign-in")],
  [
    "media type example added",
    (d) =>
      (node(op(d, LOCALE, "post"), "requestBody", "content", JSON_TYPE).example = { locale: "hr" }),
  ],
  ["document title changed", (d) => (node(d, "info").title = "Ductura API v1")],
];

describe("breaking changes, closed by default", () => {
  it("an unchanged document with the same version breaks nothing", () => {
    expect(breakingChanges(openapiDocument(), openapiDocument())).toEqual([]);
  });

  it.each(BREAKING)("breaks: %s", (name, edit, expected) => {
    expect(breakingChanges(openapiDocument(), changed(edit))).toEqual(expected);
  });

  it.each(SAFE)("safe: %s", (name, edit) => {
    expect(breakingChanges(openapiDocument(), changed(edit))).toEqual([]);
  });

  it.each(SPACES)("a %s added to a value is a change", (name, space) => {
    expect(
      breakingChanges(
        openapiDocument(),
        changed((d) => (node(okProps(d, HEALTH), "status").const = `ok${space}`)),
      ),
    ).toEqual([`GET ${HEALTH} ${OK}/properties/status/const: changed`]);
  });

  it.each(SPACES)(
    "a %s added to a field name is a removed and a new field, printed escaped",
    (name, space, printed) => {
      const after = changed((d) => {
        const props = node(formBody(d), "properties");
        props[`logout_token${space}`] = props.logout_token;
        delete props.logout_token;
        formBody(d).required = [`logout_token${space}`];
      });
      expect(breakingChanges(openapiDocument(), after)).toEqual([
        `POST ${BACKCHANNEL} ${TOKEN}: field removed`,
        `POST ${BACKCHANNEL} ${TOKEN}${printed}: field added`,
        `POST ${BACKCHANNEL} ${FORM_BODY}/required: changed`,
      ]);
    },
  );

  it.each(SPACES)("a %s added to a response field name drops the old field", (name, space) => {
    const after = changed((d) => {
      okProps(d, HEALTH)[`status${space}`] = okProps(d, HEALTH).status;
      delete okProps(d, HEALTH).status;
    });
    expect(breakingChanges(openapiDocument(), after)).toEqual([
      `GET ${HEALTH} ${OK}/properties/status: field removed`,
    ]);
  });

  it("only schema keywords are annotations: a field named description or title is a field", () => {
    const before = changed((d) => {
      okProps(d, HEALTH).description = str;
      okProps(d, HEALTH).title = str;
    });
    expect(
      breakingChanges(
        before,
        changed(() => undefined, MINOR_UP_TWICE),
      ),
    ).toEqual([
      `GET ${HEALTH} ${OK}/properties/description: field removed`,
      `GET ${HEALTH} ${OK}/properties/title: field removed`,
    ]);
  });

  it("a new field is safe in a request only when the object was and stays closed", () => {
    const open = changed((d) => delete localeBody(d).additionalProperties);
    const openWithTheme = changed((d) => {
      delete localeBody(d).additionalProperties;
      node(localeBody(d), "properties").theme = str;
    }, MINOR_UP_TWICE);
    expect(breakingChanges(open, openWithTheme)).toEqual([
      `POST ${LOCALE} ${JSON_BODY}/properties/theme: field added`,
    ]);
  });

  it("a widened schema for extra request fields is still a change", () => {
    const before = changed(
      (d) => (formBody(d).additionalProperties = { type: "string", maxLength: 3 }),
    );
    expect(
      breakingChanges(
        before,
        changed((d) => (formBody(d).additionalProperties = str), MINOR_UP_TWICE),
      ),
    ).toEqual([`POST ${BACKCHANNEL} ${FORM_BODY}/additionalProperties/maxLength: removed`]);
  });

  // Review FAIL c.6881215681: {"x": 42} passed through patternProperties despite
  // additionalProperties: false; a new optional x: string rejects it.
  it("a new request field matched by a base patternProperties is breaking", () => {
    const before = changed((d) => (localeBody(d).patternProperties = { "^x": {} }));
    const after = changed((d) => {
      localeBody(d).patternProperties = { "^x": {} };
      node(localeBody(d), "properties").x = str;
    }, MINOR_UP_TWICE);
    expect(breakingChanges(before, after)).toEqual([
      `POST ${LOCALE} ${JSON_BODY}/properties/x: field added`,
    ]);
  });

  // QA FAIL c.6881211641: a looser schema under `not` rejects {"extra": "x"}.
  it.each([
    ["request", (d: Obj) => localeBody(d), `POST ${LOCALE} ${JSON_BODY}`],
    ["response", (d: Obj) => ok(d, HEALTH), `GET ${HEALTH} ${OK}`],
  ])("a new optional field under not in a %s is breaking", (name, at, where) => {
    const closed = () => ({ type: "object", additionalProperties: false, properties: {} });
    const before = changed((d) => (at(d).not = closed()));
    const after = changed((d) => {
      at(d).not = closed();
      node(at(d), "not", "properties").extra = str;
    }, MINOR_UP_TWICE);
    expect(breakingChanges(before, after)).toEqual([`${where}/not/properties/extra: field added`]);
  });

  it("a new optional response field in an open object is still safe", () => {
    const open = (d: Obj) => {
      delete ok(d, HEALTH).additionalProperties;
      ok(d, HEALTH).patternProperties = { "^x-": str };
    };
    const before = changed(open);
    const after = changed((d) => {
      open(d);
      okProps(d, HEALTH).uptime = { type: "number" };
    }, MINOR_UP_TWICE);
    expect(breakingChanges(before, after)).toEqual([]);
  });
});

// Names such as "toString" or "__proto__" exist on every object through its prototype;
// only own keys of the document may count.
describe("inherited key names", () => {
  const ownKey = (o: Obj, key: string, value: unknown) =>
    Object.defineProperty(o, key, { value, enumerable: true, writable: true, configurable: true });

  it.each(["toString", "constructor", "__proto__", "hasOwnProperty"])(
    "a response field named %s that is removed is reported",
    (key) => {
      const before = changed((d) => ownKey(okProps(d, HEALTH), key, {}));
      expect(
        breakingChanges(
          before,
          changed(() => undefined, MINOR_UP_TWICE),
        ),
      ).toEqual([`GET ${HEALTH} ${OK}/properties/${key}: field removed`]);
    },
  );

  it.each(["toString", "constructor", "__proto__", "valueOf"])(
    "a new request field named %s in an open request is reported",
    (key) => {
      const after = changed((d) => ownKey(node(formBody(d), "properties"), key, { maxLength: 1 }));
      expect(breakingChanges(openapiDocument(), after)).toEqual([
        `POST ${BACKCHANNEL} ${FORM_BODY}/properties/${key}: field added`,
      ]);
    },
  );

  it("a field named __proto__ keeps its own schema through normalization", () => {
    const withProto = (maxLength: number, version: string) =>
      changed(
        (d) => ownKey(okProps(d, HEALTH), "__proto__", { type: "string", maxLength }),
        version,
      );
    expect(breakingChanges(withProto(1, MINOR_UP), withProto(2, MINOR_UP_TWICE))).toEqual([
      `GET ${HEALTH} ${OK}/properties/__proto__/maxLength: changed`,
    ]);
  });

  it("a status, header, content type or path named like a prototype key is compared", () => {
    const before = changed((d) => {
      ownKey(responses(d, HEALTH), "constructor", { description: "x" });
      ownKey(node(responses(d, LOGIN), "303", "headers"), "toString", { schema: str });
      ownKey(node(op(d, LOCALE, "post"), "requestBody", "content"), "valueOf", { schema: str });
      ownKey(paths(d), "__proto__", { get: structuredClone(op(d, HEALTH)) });
    });
    expect(
      breakingChanges(
        before,
        changed(() => undefined, MINOR_UP_TWICE),
      ),
    ).toEqual([
      `GET ${LOGIN} responses/303/headers/toString: removed`,
      `GET ${HEALTH} responses/constructor: removed`,
      `POST ${LOCALE} requestBody/content/valueOf: removed`,
      "GET __proto__: route removed",
    ]);
  });
});

describe("version field", () => {
  it("the published version is major 1, as in the file name", () => {
    expect(MAJOR).toBe(1);
  });

  it.each([
    [
      "changed document, same version",
      BASE,
      [`info.version: the document changed but the version did not rise above ${BASE}`],
    ],
    ["changed document, patch raised", PATCH_UP, []],
    ["changed document, minor raised", MINOR_UP, []],
    [
      "version lowered",
      "0.9.0",
      [
        "info.version: major changed from 1 to 0; a new major is a new document",
        `info.version: lowered from ${BASE} to 0.9.0`,
      ],
    ],
    [
      "new major in the v1 document",
      "2.0.0",
      ["info.version: major changed from 1 to 2; a new major is a new document"],
    ],
    ["not major.minor.patch", "1.1", ["info.version: 1.1 is not major.minor.patch"]],
  ])("%s", (name, version, expected) => {
    expect(breakingChanges(openapiDocument(), changed(addRoute, version))).toEqual(expected);
  });

  it("a description-only change still needs a higher version", () => {
    expect(
      breakingChanges(
        openapiDocument(),
        changed((d) => (op(d, HEALTH).description = "liveness"), BASE),
      ),
    ).toEqual([`info.version: the document changed but the version did not rise above ${BASE}`]);
  });

  it("reads the single-number version of the first published document as 1.0.0", () => {
    const before = structuredClone(openapiDocument()) as Obj;
    node(before, "info").version = "1";
    expect(breakingChanges(before, openapiDocument())).toEqual([]);
  });
});

// DAN-791: a oneOf whose branches are told apart by a required const field
// (the code in `error`) cannot have one value match two branches, so a new
// optional field in a branch is as safe as in an anyOf. Every other oneOf
// stays closed: a new field there can merge two branches.
describe("a oneOf with a discriminator", () => {
  const AT = `GET ${HEALTH} responses/409/content/application~1json/schema`;
  type Branch = Obj;
  const branch = (code: unknown, extra: Obj = {}): Branch => ({
    type: "object",
    additionalProperties: false,
    required: ["error"],
    properties: { error: { type: "string", const: code } },
    ...extra,
  });
  const withOneOf = (branches: () => Branch[], edit: (b: Branch[]) => void, version: string) =>
    changed((d) => {
      const oneOf = branches();
      edit(oneOf);
      responses(d, HEALTH)["409"] = {
        description: "a, b",
        content: { [JSON_TYPE]: { schema: { oneOf } } },
      };
    }, version);
  const addField =
    (i: number, name = "code") =>
    (b: Branch[]) =>
      void (node(b[i], "properties")[name] = { type: "string" });
  const check = (branches: () => Branch[], edit: (b: Branch[]) => void) =>
    breakingChanges(
      withOneOf(branches, () => undefined, MINOR_UP),
      withOneOf(branches, edit, MINOR_UP_TWICE),
    );

  it("a new optional field in a branch is safe", () => {
    expect(check(() => [branch("a"), branch("b"), branch("c")], addField(1))).toEqual([]);
  });

  it("the same new field in every branch is safe", () => {
    const all = (b: Branch[]) => b.forEach((_, i) => addField(i)(b));
    expect(check(() => [branch("a"), branch("b")], all)).toEqual([]);
  });

  it("merging branches still fails: {b?} added to {a?} lets {b} match both", () => {
    const loose = (name: string): Branch => ({
      type: "object",
      additionalProperties: false,
      properties: { [name]: { type: "string" } },
    });
    expect(check(() => [loose("a"), loose("b")], addField(0, "b"))).toEqual([
      `${AT}/oneOf/0/properties/b: field added`,
    ]);
  });

  it.each([
    ["two branches share the const", () => [branch("a"), branch("a")]],
    ["the field is not required in one branch", () => [branch("a"), branch("b", { required: [] })]],
    [
      "a branch is not type object",
      () => {
        const untyped = branch("b");
        delete untyped.type;
        return [branch("a"), untyped];
      },
    ],
    [
      "a branch has enum, not const",
      () => [branch("a"), branch("b", { properties: { error: { type: "string", enum: ["b"] } } })],
    ],
    ["there is one branch only", () => [branch("a")]],
  ])("no discriminator when %s: a new field is reported", (_, branches) => {
    expect(check(branches as () => Branch[], addField(0))).toEqual([
      `${AT}/oneOf/0/properties/code: field added`,
    ]);
  });

  it("a discriminator only in the new document is not enough", () => {
    const before = withOneOf(
      () => [branch("a"), branch("b", { required: [] })],
      () => undefined,
      MINOR_UP,
    );
    const after = withOneOf(() => [branch("a"), branch("b")], addField(0), MINOR_UP_TWICE);
    expect(breakingChanges(before, after)).toEqual([
      `${AT}/oneOf/0/properties/code: field added`,
      `${AT}/oneOf/1/required: changed`,
    ]);
  });

  it("a new required field in a branch is reported", () => {
    const required = (b: Branch[]) => {
      addField(0)(b);
      (b[0] as Obj).required = ["error", "code"];
    };
    expect(check(() => [branch("a"), branch("b")], required)).toEqual([
      `${AT}/oneOf/0/properties/code: field added`,
      `${AT}/oneOf/0/required: changed`,
    ]);
  });

  // Self-review of DAN-791: beside unevaluatedProperties an old client checks a
  // name no branch declares against that schema, so {n: "x"} would be refused.
  it("a discriminated oneOf beside unevaluatedProperties stays closed", () => {
    const at = (d: Obj) => node(responses(d, HEALTH), "409", "content", JSON_TYPE, "schema");
    const before = withOneOf(
      () => [branch("a"), branch("b")],
      () => undefined,
      MINOR_UP,
    );
    at(before).unevaluatedProperties = { type: "number" };
    const after = withOneOf(() => [branch("a"), branch("b")], addField(0, "n"), MINOR_UP_TWICE);
    at(after).unevaluatedProperties = { type: "number" };
    expect(breakingChanges(before, after)).toEqual([`${AT}/oneOf/0/properties/n: field added`]);
  });

  // Codex c.4581775140: the same through an allOf, and an allOf alone.
  it.each([
    ["a discriminated oneOf inside an allOf", (b: Obj[]) => ({ allOf: [{ oneOf: b }] })],
    ["an allOf", (b: Obj[]) => ({ allOf: b })],
    ["an anyOf inside an allOf", (b: Obj[]) => ({ allOf: [{ anyOf: b }] })],
  ])("%s below unevaluatedProperties stays closed", (_, wrap) => {
    const open = (code: string): Obj => {
      const b = branch(code);
      delete b.additionalProperties;
      return b;
    };
    const doc = (field: boolean, version: string) =>
      changed((d) => {
        const branches = [open("a"), open("b")];
        if (field) node(branches[0], "properties").n = str;
        responses(d, HEALTH)["409"] = {
          description: "a, b",
          content: {
            [JSON_TYPE]: {
              schema: { ...wrap(branches), unevaluatedProperties: { type: "number" } },
            },
          },
        };
      }, version);
    const found = breakingChanges(doc(false, MINOR_UP), doc(true, MINOR_UP_TWICE));
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/\/properties\/n: field added$/u);
  });

  it("a discriminated oneOf under not stays closed", () => {
    const before = changed((d) => (ok(d, HEALTH).not = { oneOf: [branch("a"), branch("b")] }));
    const after = changed((d) => {
      ok(d, HEALTH).not = { oneOf: [branch("a"), branch("b")] };
      node(list(ok(d, HEALTH).not, "oneOf")[0], "properties").code = str;
    }, MINOR_UP_TWICE);
    expect(breakingChanges(before, after)).toEqual([
      `GET ${HEALTH} ${OK}/not/oneOf/0/properties/code: field added`,
    ]);
  });
});

// SECOND_FACTOR_REFUSAL (owner's decision of 18 December 2026): a route that
// declared no 403 may gain the gate's 403 forbidden with its x-errors entry,
// and nothing else about that status.
describe("the second-factor refusal on a route that declared no 403", () => {
  const METRICS = "/api/v1/infrastructure/metrics";
  const plainForbidden = (e: unknown) => (e as Obj).status === 403;
  // The published document with the metrics view's 403 removed: a route as it
  // was before the gate covered it.
  const without403 = (): Obj => {
    const doc = structuredClone(openapiDocument()) as Obj;
    delete responses(doc, METRICS)["403"];
    const o = op(doc, METRICS);
    o["x-errors"] = list(o, "x-errors").filter((e) => !plainForbidden(e));
    return doc;
  };
  const withRefusal = (edit: (doc: Obj) => void = () => {}): Obj => {
    const doc = structuredClone(openapiDocument()) as Obj;
    node(doc, "info").version = MINOR_UP;
    edit(doc);
    return doc;
  };
  const reasons = (d: Obj) =>
    list(
      node(responses(d, METRICS), "403", "content", JSON_TYPE, "schema", "properties", "reason"),
      "anyOf",
    );

  it("the gate's 403 and its x-errors entry are not breaking", () => {
    expect(breakingChanges(without403(), withRefusal())).toEqual([]);
  });

  it("a 403 without the second-factor reason is still breaking", () => {
    const after = withRefusal((d) => {
      delete node(responses(d, METRICS), "403", "content", JSON_TYPE, "schema", "properties")
        .reason;
    });
    expect(breakingChanges(without403(), after)).toContain(`GET ${METRICS} responses/403: added`);
  });

  it("a reason other than the gate's is still breaking", () => {
    const after = withRefusal((d) => reasons(d).push({ const: "other", type: "string" }));
    expect(breakingChanges(without403(), after)).toContain(`GET ${METRICS} responses/403: added`);
  });

  it("another new error beside the refusal is still breaking", () => {
    const after = withRefusal((d) =>
      list(op(d, METRICS), "x-errors").push({
        status: 409,
        code: "conflict",
        key: "errors.conflict",
      }),
    );
    expect(breakingChanges(without403(), after)).toContain(`GET ${METRICS} x-errors: changed`);
  });

  it("the refusal without its x-errors entry is still breaking", () => {
    const after = withRefusal((d) => {
      const o = op(d, METRICS);
      o["x-errors"] = list(o, "x-errors").filter((e) => !plainForbidden(e));
    });
    expect(breakingChanges(without403(), after)).toContain(`GET ${METRICS} responses/403: added`);
  });

  // A write already declares the request-origin refusals as a 403 oneOf; the
  // gate's refusal joins it as one more branch.
  const SETTINGS = "/api/v1/settings/values";
  const forbiddenBranch = (b: unknown) =>
    (node(b, "properties", "error") as Obj).const === "forbidden";
  const withoutForbiddenBranch = (): Obj => {
    const doc = structuredClone(openapiDocument()) as Obj;
    const schema = node(responses(doc, SETTINGS, "put"), "403", "content", JSON_TYPE, "schema");
    schema.oneOf = list(schema, "oneOf").filter((b) => !forbiddenBranch(b));
    const o = op(doc, SETTINGS, "put");
    o["x-errors"] = list(o, "x-errors").filter((e) => (e as Obj).code !== "forbidden");
    return doc;
  };

  it("the refusal as a new branch of a write's 403 oneOf is not breaking", () => {
    expect(breakingChanges(withoutForbiddenBranch(), withRefusal())).toEqual([]);
  });

  it("a new branch beside a dropped origin refusal is still breaking", () => {
    const after = withRefusal((d) => {
      const schema = node(responses(d, SETTINGS, "put"), "403", "content", JSON_TYPE, "schema");
      schema.oneOf = list(schema, "oneOf").slice(1);
    });
    expect(breakingChanges(withoutForbiddenBranch(), after).length).toBeGreaterThan(0);
  });
});

// APPROVED_WIDENINGS (owner's decision (A) of 19 December 2026, Ductus#2074
// c.7859574659; ED-OGL-POPISI-SRV-2): evidence.open.post may send
// workSchemaVersion 5, and nothing else about that union or route changes.
describe("the approved widening of evidence.open.post workSchemaVersion", () => {
  const OPEN = "/api/v1/evidence/open";
  const FIVE = { const: 5, type: "number" };
  const union = (d: Obj, field = "workSchemaVersion") =>
    node(responses(d, OPEN, "post"), "200", "content", JSON_TYPE, "schema", "properties", field);
  const is = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // The published document as it was before the widening: 1 to 4.
  const before = (): Obj => {
    const doc = structuredClone(openapiDocument()) as Obj;
    const u = union(doc);
    u.anyOf = list(u, "anyOf").filter((b) => !is(b, FIVE));
    return doc;
  };
  const after = (edit: (doc: Obj) => void = () => {}): Obj => {
    const doc = before();
    node(doc, "info").version = MINOR_UP;
    edit(doc);
    return doc;
  };
  const where = `POST ${OPEN} ${OK}/properties/workSchemaVersion/anyOf`;
  const at = `${where}: changed`;

  it("the published union ends in 5", () => {
    expect(list(union(openapiDocument() as Obj), "anyOf").at(-1)).toEqual(FIVE);
  });

  it("5 appended to the union is not breaking", () => {
    expect(
      breakingChanges(
        before(),
        after((d) => list(union(d), "anyOf").push(FIVE)),
      ),
    ).toEqual([]);
  });

  it("another value appended is still breaking", () => {
    const six = after((d) => list(union(d), "anyOf").push({ const: 6, type: "number" }));
    expect(breakingChanges(before(), six)).toEqual([at]);
  });

  it("5 twice, or 5 placed before the old values, is still breaking", () => {
    const twice = after((d) => list(union(d), "anyOf").push(FIVE, FIVE));
    const first = after((d) => list(union(d), "anyOf").unshift(FIVE));
    expect(breakingChanges(before(), twice)).toEqual([at]);
    expect(breakingChanges(before(), first)).toEqual([at]);
  });

  it("5 with an old value dropped is still breaking", () => {
    const dropped = after((d) => {
      const u = union(d);
      u.anyOf = [...list(u, "anyOf").slice(1), FIVE];
    });
    // Same length, so each changed branch is reported on its own.
    expect(breakingChanges(before(), dropped)).toContain(`${where}/0/const: changed`);
  });

  it("the same widening of another field is still breaking", () => {
    const other = after((d) => list(union(d, "schemaVersion"), "anyOf").push(FIVE));
    expect(breakingChanges(before(), other)).toEqual([
      `POST ${OPEN} ${OK}/properties/schemaVersion/anyOf: changed`,
    ]);
  });
});

// APPROVED_RELAXATIONS (ARH-B1b, owner's decision O5 of 21 December 2026): GET
// /api/v1/me roles may be empty, and nothing else about that schema or route changes.
describe("the approved relaxation of profile.me.get roles", () => {
  const ME = "/api/v1/me";
  const roles = (d: Obj, field = "roles") =>
    node(responses(d, ME, "get"), "200", "content", JSON_TYPE, "schema", "properties", field);
  // The published document as it was before the relaxation: at least one role.
  const before = (): Obj => {
    const doc = structuredClone(openapiDocument()) as Obj;
    roles(doc).minItems = 1;
    return doc;
  };
  const after = (edit: (doc: Obj) => void = () => {}): Obj => {
    const doc = before();
    node(doc, "info").version = MINOR_UP;
    edit(doc);
    return doc;
  };
  const where = `GET ${ME} ${OK}/properties/roles`;

  it("the published roles have no lower bound", () => {
    expect(roles(openapiDocument() as Obj)).not.toHaveProperty("minItems");
  });

  it("minItems 1 removed from roles is not breaking", () => {
    expect(
      breakingChanges(
        before(),
        after((d) => delete roles(d).minItems),
      ),
    ).toEqual([]);
  });

  it("another bound removed with it, or a raised bound, is still breaking", () => {
    const withMax = (d: Obj) => (roles(d).maxItems = 5);
    const both = (() => {
      const a = before();
      withMax(a);
      return [a, after((d) => delete roles(d).minItems)] as const;
    })();
    // Not the approved change alone, so neither removal is let through.
    expect(breakingChanges(...both)).toEqual([
      `${where}/maxItems: removed`,
      `${where}/minItems: removed`,
    ]);
    expect(
      breakingChanges(
        before(),
        after((d) => (roles(d).minItems = 2)),
      ),
    ).toEqual([`${where}/minItems: changed`]);
  });

  it("a lower bound other than 1 removed is still breaking", () => {
    const two = before();
    roles(two).minItems = 2;
    expect(
      breakingChanges(
        two,
        after((d) => delete roles(d).minItems),
      ),
    ).toEqual([`${where}/minItems: removed`]);
  });

  it("the same relaxation on another route is still breaking", () => {
    const doc = structuredClone(openapiDocument()) as Obj;
    const paths = Object.keys(node(doc, "paths"));
    const other = paths.find((p) => p !== ME && node(doc, "paths", p).get !== undefined)!;
    const a = structuredClone(doc);
    node(responses(a, other, "get"), "200", "content", JSON_TYPE, "schema").minItems = 1;
    const b = structuredClone(doc);
    node(b, "info").version = MINOR_UP;
    expect(breakingChanges(a, b)).toEqual([`GET ${other} ${OK}/minItems: removed`]);
  });
});

// APPROVED_INSERTIONS (ED-FAK-02, owner's decision of 2 January 2027): the
// citation style unions may gain Harvard and ISO 690, and nothing else.
describe("the approved insertion of the Harvard and ISO 690 citation styles", () => {
  const NEW = ["harvard", "iso690"];
  const isNew = (b: unknown) => NEW.includes((b as Obj).const as string);
  const style = (value: string) => ({ const: value, type: "string" });
  /** Every union in the document that offers Harvard, that is, every style union. */
  const unions = (value: unknown, found: Obj[] = []): Obj[] => {
    if (typeof value !== "object" || value === null) return found;
    const anyOf = (value as Obj).anyOf;
    if (Array.isArray(anyOf) && anyOf.some((b) => (b as Obj).const === "harvard"))
      found.push(value as Obj);
    for (const v of Object.values(value)) unions(v, found);
    return found;
  };
  // The document goes through JSON so a union shared by two routes becomes two.
  const published = (): Obj => JSON.parse(JSON.stringify(openapiDocument())) as Obj;
  const before = (): Obj => {
    const doc = published();
    for (const u of unions(doc)) u.anyOf = list(u, "anyOf").filter((b) => !isNew(b));
    return doc;
  };
  const after = (edit: (u: Obj) => void = () => {}): Obj => {
    const doc = published();
    node(doc, "info").version = MINOR_UP;
    unions(doc).forEach(edit);
    return doc;
  };
  const count = unions(published()).length;

  it("covers fifteen unions of twelve routes", () => {
    expect(count).toBe(15);
    expect(breakingChanges(before(), after())).toEqual([]);
  });

  it.each([
    ["a third value", (u: Obj) => list(u, "anyOf").push(style("mla"))],
    [
      "one of the two alone",
      (u: Obj) => (u.anyOf = list(u, "anyOf").filter((b) => (b as Obj).const !== "iso690")),
    ],
    ["a value twice", (u: Obj) => list(u, "anyOf").push(style("harvard"))],
    ["an old value dropped", (u: Obj) => (u.anyOf = list(u, "anyOf").slice(1))],
    ["another keyword with them", (u: Obj) => (u.default = "fpzg")],
  ])("%s is still breaking on every union", (_name, edit) => {
    const reported = breakingChanges(before(), after(edit));
    expect(reported.filter((line) => line.endsWith("/anyOf: changed"))).toHaveLength(count);
  });

  it("the same two values on another union are still breaking", () => {
    const route = "/api/v1/evidence/open";
    const version = (d: Obj) =>
      node(
        responses(d, route, "post"),
        "200",
        "content",
        JSON_TYPE,
        "schema",
        "properties",
        "workSchemaVersion",
      );
    const other = after();
    list(version(other), "anyOf").push(...NEW.map(style));
    expect(breakingChanges(before(), other)).toEqual([
      `POST ${route} ${OK}/properties/workSchemaVersion/anyOf: changed`,
    ]);
  });
});
