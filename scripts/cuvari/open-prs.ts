// Migration numbers of this branch against the open pull requests. The database
// skips the second migration with the same version silently (dbmate), and each
// branch alone is green, so only the comparison between branches shows it.
import path from "node:path";

import { DATABASES, versionOf } from "../db/index.ts";

/** Calls `gh api <path>` and returns the parsed JSON; rejects when gh does not answer. */
export type Api = (path: string) => Promise<unknown>;

export type OpenPr = { readonly number: number; readonly branch: string };

const PAGE = 100;
const MAX_PAGES = 30;

/** Every page of a list; a page that is not a list rejects instead of ending the list early. */
async function all(api: Api, url: string): Promise<unknown[]> {
  const items: unknown[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const part = await api(`${url}${url.includes("?") ? "&" : "?"}per_page=${PAGE}&page=${page}`);
    if (!Array.isArray(part)) throw new Error(`gh api ${url}: the answer is not a list`);
    items.push(...(part as unknown[]));
    if (part.length < PAGE) return items;
  }
  throw new Error(`gh api ${url}: more than ${MAX_PAGES * PAGE} entries`);
}

export async function openPrs(api: Api): Promise<OpenPr[]> {
  const list = (await all(api, "repos/{owner}/{repo}/pulls?state=open")) as {
    number: number;
    head: { ref: string };
  }[];
  return list.map(({ number, head }) => ({ number, branch: head.ref }));
}

/** Files that the pull request adds, changes or renames; not the ones it removes. */
export async function prFiles(api: Api, number: number): Promise<string[]> {
  const list = (await all(api, `repos/{owner}/{repo}/pulls/${number}/files`)) as {
    filename: string;
    status: string;
  }[];
  return list.filter(({ status }) => status !== "removed").map(({ filename }) => filename);
}

const DIRS = new Set(DATABASES.map(({ migrationsDir }) => migrationsDir));

/** `<directory>/<version>` of a migration, undefined for any other file. */
function slot(file: string): string | undefined {
  const dir = path.posix.dirname(file);
  const version = versionOf(path.posix.basename(file));
  return DIRS.has(dir) && version !== undefined ? `${dir}/${version}` : undefined;
}

/**
 * One message per migration of ours whose number another pull request gives to a
 * different file. The same file in both is one migration (a branch on top of the
 * other, or a merge train), not a collision.
 */
export function collisions(
  ours: readonly string[],
  theirs: readonly { readonly pr: number; readonly files: readonly string[] }[],
): string[] {
  return ours.flatMap((file) =>
    theirs.flatMap(({ pr, files }) =>
      files
        .filter((other) => slot(file) !== undefined && slot(other) === slot(file) && other !== file)
        .map((other) => `${file} ima isti broj kao ${other} iz #${pr}`),
    ),
  );
}
