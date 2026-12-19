// POST-SRV-MOJI-PODACI: the package of the caller's own data, one
// deterministic ZIP (stored entries, a fixed timestamp, names in a fixed
// order) of two files: moji-podaci.json, the data as the database read them,
// and moji-podaci.html, the same data as a readable page in Croatian. Every
// text of the data is escaped and stands only in element text, never in an
// attribute; the page has no script and loads nothing. It carries no policy of
// its own: only server/http/security names one (SRV-1401). Nothing here reads
// a clock, the network or a database.
import { messagesHr } from "../../../locales/index.ts";
import { type MyDataContents, zagrebReadableMinute } from "../../database/index.ts";
import { writeZip } from "../../downloads/index.ts";

export const MY_DATA_FORMAT = "ductura-my-data-v1";
export const MY_DATA_FILENAME = "moji-podaci.zip";
export const MY_DATA_JSON_FILE = "moji-podaci.json";
export const MY_DATA_HTML_FILE = "moji-podaci.html";

const PAGE = messagesHr.myDataExport.page;

const ROLE_LABELS: ReadonlyMap<string, string> = new Map([
  ["student", PAGE.roleStudent],
  ["teacher", PAGE.roleTeacher],
  ["institution_admin", PAGE.roleInstitutionAdmin],
  ["network_engineer", PAGE.roleNetworkEngineer],
]);

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Text for the page: every character that could open markup is an entity. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ESCAPES[character] ?? character);
}

/** An instant as a person in Zagreb reads it; none is an empty cell. */
const when = (instant: string | null) => (instant === null ? "" : zagrebReadableMinute(instant));

const json = (value: unknown) => (value === null ? "" : JSON.stringify(value));

function table(headings: readonly string[], rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return `<p>${escapeHtml(PAGE.none)}</p>`;
  const head = headings.map((heading) => `<th scope="col">${escapeHtml(heading)}</th>`).join("");
  const body = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
    .join("\n");
  return `<table>\n<thead><tr>${head}</tr></thead>\n<tbody>\n${body}\n</tbody>\n</table>`;
}

function section(title: string, content: string): string {
  return `<section>\n<h2>${escapeHtml(title)}</h2>\n${content}\n</section>`;
}

/** The readable page of the package. */
export function myDataHtml(contents: MyDataContents): string {
  const { profile } = contents;
  const name = [profile.givenName, profile.familyName].filter((part) => part !== null).join(" ");
  const roles = profile.roles.map((role) => ROLE_LABELS.get(role) ?? role).join(", ");
  const facts: [string, string][] = [
    [PAGE.name, name],
    [PAGE.institution, profile.institution.displayName ?? profile.institution.slug],
    [PAGE.roles, roles],
    [PAGE.interfaceLocale, profile.interfaceLocale ?? ""],
    [PAGE.accountCreatedAt, when(profile.accountCreatedAt)],
  ];
  const profileList = `<dl>\n${facts
    .map(([term, value]) => `<dt>${escapeHtml(term)}</dt><dd>${escapeHtml(value)}</dd>`)
    .join("\n")}\n</dl>`;
  return [
    "<!DOCTYPE html>",
    '<html lang="hr">',
    "<head>",
    '<meta charset="utf-8">',
    `<title>${escapeHtml(PAGE.title)}</title>`,
    "<style>body{font-family:sans-serif;margin:2rem;max-width:60rem}table{border-collapse:collapse}th,td{border:1px solid #999;padding:.25rem .5rem;text-align:left;vertical-align:top;white-space:pre-wrap}</style>",
    "</head>",
    "<body>",
    `<h1>${escapeHtml(PAGE.title)}</h1>`,
    `<p>${escapeHtml(PAGE.intro)}</p>`,
    `<p>${escapeHtml(PAGE.notIncluded)}</p>`,
    section(PAGE.profile, profileList),
    section(
      PAGE.settings,
      table(
        [PAGE.key, PAGE.value, PAGE.updatedAt],
        contents.settings.map((row) => [row.key, json(row.value), when(row.updatedAt)]),
      ),
    ),
    section(
      PAGE.settingsHistory,
      table(
        [PAGE.key, PAGE.oldValue, PAGE.newValue, PAGE.changedBy, PAGE.changedAt],
        contents.settingsHistory.map((row) => [
          row.key,
          json(row.oldValue),
          json(row.newValue),
          row.changedByMe ? PAGE.changedByMe : PAGE.changedByBound,
          when(row.changedAt),
        ]),
      ),
    ),
    section(
      PAGE.notifications,
      table(
        [PAGE.kind, PAGE.createdAt, PAGE.readAt, PAGE.archivedAt],
        contents.notifications.map((row) => [
          row.kind,
          when(row.createdAt),
          when(row.readAt),
          when(row.archivedAt),
        ]),
      ),
    ),
    section(
      PAGE.messages,
      table(
        [PAGE.conversation, PAGE.sentAt, PAGE.body],
        contents.messages.map((row) => [row.conversationId, when(row.sentAt), row.body]),
      ),
    ),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/**
 * The ZIP of one export: the same contents, export id and time give the same
 * bytes. `readAt` is when the link was used and the data were read.
 */
export function myDataPackage(
  contents: MyDataContents,
  exportId: string,
  readAt: string,
): Uint8Array {
  const encoder = new TextEncoder();
  const data = { format: MY_DATA_FORMAT, exportId, readAt, ...contents };
  return writeZip([
    { name: MY_DATA_JSON_FILE, data: encoder.encode(`${JSON.stringify(data, null, 2)}\n`) },
    { name: MY_DATA_HTML_FILE, data: encoder.encode(myDataHtml(contents)) },
  ]);
}
