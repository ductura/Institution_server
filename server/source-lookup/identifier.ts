export type SourceIdentifier = { kind: "doi" | "isbn"; value: string };

export const SOURCE_IDENTIFIER_MAX_LENGTH = 512;

function doiFrom(input: string): string | null {
  const original = input.replace(/^doi:\s*/iu, "");
  const resolver = /^https?:\/\/(?:dx\.)?doi\.org\//iu.exec(original);
  let value = original;
  if (resolver) {
    try {
      value = decodeURIComponent(original.slice(resolver[0].length).split(/[?#]/u, 1)[0] ?? "");
    } catch {
      return null;
    }
  }
  value = value.toLowerCase();
  return value.length <= SOURCE_IDENTIFIER_MAX_LENGTH &&
    /^10\.\d{4,9}\/.+/u.test(value) &&
    !/[\p{White_Space}\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
    ? value
    : null;
}

function isbnFrom(input: string): string | null {
  const value = input
    .replace(/^isbn(?:-1[03])?(?::\s*|\s+)/iu, "")
    .replace(/[-\p{White_Space}]/gu, "")
    .toUpperCase();
  const ten = /^[0-9]{9}[0-9X]$/u.test(value);
  if (!ten && !/^97[89][0-9]{10}$/u.test(value)) return null;
  const sum = Array.from(value).reduce((total, digit, index) => {
    const weight = ten ? 10 - index : (index % 2) * 2 + 1;
    return total + weight * (digit === "X" ? 10 : Number(digit));
  }, 0);
  return sum % (ten ? 11 : 10) === 0 ? value : null;
}

// The page parts a publisher adds after the DOI in its own addresses, possibly several
// (/full/html). The lookbehind keeps the first segment after the DOI prefix.
const DOI_PAGE_SUFFIX =
  /(?<!^10\.\d{4,9})(?:(?:\/(?:full|abstract|pdf|epub|summary|meta|html)|\.pdf)+\/?|\/)$/iu;

function firstValid(
  candidates: ReadonlyArray<string | null | undefined>,
  read: (candidate: string) => string | null,
): string | null {
  for (const candidate of candidates) {
    const value = typeof candidate === "string" ? read(candidate) : null;
    if (value !== null) return value;
  }
  return null;
}

/**
 * The DOI or ISBN written in a web address. The address itself is only read as
 * text: it is never requested and never sent to a catalogue (D-232).
 */
function identifierFromUrl(input: string): SourceIdentifier | null {
  if (/[\p{White_Space}\p{Cc}\p{Cf}\p{Cs}]/u.test(input) || !/^https?:\/\//iu.test(input)) {
    return null;
  }
  let url: URL;
  let path: string;
  try {
    url = new URL(input);
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;

  // A parameter that holds no DOI or ISBN (?id=7) does not hide the one in the path.
  const written = /^(?:dx\.|www\.)?doi\.org$/u.test(url.hostname)
    ? [path.slice(1)]
    : [
        url.searchParams.get("doi"),
        url.searchParams.get("id"),
        /\/(10\.\d{4,9}\/.+)$/u.exec(path)?.[1]?.replace(DOI_PAGE_SUFFIX, ""),
      ];
  const doi = firstValid(written, doiFrom);
  if (doi !== null) return { kind: "doi", value: doi };

  const isbn = firstValid(
    [
      url.searchParams.get("isbn"),
      /^ISBN:?([0-9Xx-]+)$/u.exec(url.searchParams.get("vid") ?? "")?.[1],
      /\/isbn\/([0-9Xx-]+)(?:\/|$)/iu.exec(path)?.[1],
    ],
    isbnFrom,
  );
  return isbn === null ? null : { kind: "isbn", value: isbn };
}

export function parseSourceIdentifier(kind: unknown, raw: unknown): SourceIdentifier | null {
  if (typeof raw !== "string" || raw.length > SOURCE_IDENTIFIER_MAX_LENGTH) return null;
  if (kind === "url") return identifierFromUrl(raw.trim());
  if (kind !== "doi" && kind !== "isbn") return null;
  const value = kind === "doi" ? doiFrom(raw.trim()) : isbnFrom(raw.trim());
  return value === null ? null : { kind, value };
}
