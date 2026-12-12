// PRAVO-IZVOZ-USTANOVA (M10.6-P02): the private directory of the exit
// packages. A package lives at <exitId>/<manifestSha256>/, named by the
// SHA-256 of its own manifest, as the contract ductura-institution-exit-v1
// lays it out: manifest.json, manifest.json.sha256 (the hash is kept beside
// the manifest, never in it) and data/class-NN.jsonl. Each run writes into a
// directory of its own, <exitId>/.attempt-<random>, and the package appears in
// one rename, so nobody ever sees half a package and two runs of one exit
// (a run left behind and the run that took it over) never write into each
// other's files. The database names the package of a ready exit by the hash
// it holds. Directories are 0700 and files 0600: the package holds every row
// of the institution. Handing it over (channel, encryption) is P03.
import { createHash, randomUUID } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { checkInstitutionExitManifestV1 } from "../../contracts/index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SHA256 = /^[0-9a-f]{64}$/u;
/** The data files of the package; the contract's pattern, narrowed to one file per class. */
const DATA_FILE = /^data\/class-(0[1-9]|[12][0-9]|30)\.jsonl$/u;

export type InstitutionExitPackageWriter = {
  /** Creates an empty data file. */
  create(path: string): Promise<void>;
  /** Appends text to one data file of the package. */
  append(path: string, text: string): Promise<void>;
  /** Writes the manifest and its hash, then makes the package whole in one rename. */
  commit(manifestJson: string, manifestSha256: string): Promise<void>;
  /** Removes what this run wrote; never throws. */
  abort(): Promise<void>;
};

export type InstitutionExitStorage = {
  /**
   * The hash of a whole package of this exit already in the directory (a run
   * that wrote it and could not finish the exit), or null: its directory is
   * named by the hash, the manifest hashes to it, the hash file says the same
   * and the contract's reader takes the manifest of this exit.
   */
  finished(exitId: string): Promise<string | null>;
  /** A fresh directory for one run of this exit. */
  open(exitId: string): Promise<InstitutionExitPackageWriter>;
};

/** True when the configured directory can hold packages (an absolute path). */
export function isInstitutionExitDirectory(directory: string): boolean {
  return directory !== "" && isAbsolute(directory);
}

/** The directory of the packages, or "" when none is configured outside development and test. */
export function institutionExitDirectory(env: NodeJS.ProcessEnv, root: string): string {
  const local = env.NODE_ENV === "development" || env.NODE_ENV === "test";
  return (
    env.DUCTURA_INSTITUTION_EXIT_DIRECTORY ??
    (local ? join(root, ".local", "institution-exits") : "")
  );
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export function institutionExitStorage(directory: string): InstitutionExitStorage {
  const exitDirectory = (exitId: string): string => {
    if (!isInstitutionExitDirectory(directory) || !UUID.test(exitId)) {
      throw new Error("institution exit storage unavailable");
    }
    return join(directory, exitId);
  };

  async function whole(exitId: string, at: string, name: string): Promise<boolean> {
    try {
      const manifestJson = await readFile(join(at, "manifest.json"), "utf8");
      const kept = await readFile(join(at, "manifest.json.sha256"), "utf8");
      if (sha256(manifestJson) !== name || kept !== `${name}\n`) return false;
      const checked = checkInstitutionExitManifestV1(JSON.parse(manifestJson));
      if (!checked.ok || checked.manifest.exitId !== exitId) return false;
      // The data files are written without a forced flush, so a crash can
      // leave the manifest whole and a file short or missing (codex
      // 4899108733): every file the manifest lists must be there with its
      // length and hash, and nothing else may be in data/.
      const listed = checked.manifest.files;
      const present = (await readdir(join(at, "data"))).map((n) => `data/${n}`).sort();
      const expected = listed.map((f) => f.path).sort();
      if (present.length !== expected.length || present.some((p, i) => p !== expected[i])) {
        return false;
      }
      for (const file of listed) {
        if (!DATA_FILE.test(file.path)) return false;
        const bytes = await readFile(join(at, file.path));
        if (bytes.length !== file.byteLength) return false;
        if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  return {
    async finished(exitId) {
      const root = exitDirectory(exitId);
      let names: string[];
      try {
        names = await readdir(root);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
      for (const name of names.filter((n) => SHA256.test(n)).sort()) {
        if (await whole(exitId, join(root, name), name)) return name;
      }
      return null;
    },

    async open(exitId) {
      const root = exitDirectory(exitId);
      const attempt = join(root, `.attempt-${randomUUID()}`);
      await mkdir(join(attempt, "data"), { recursive: true, mode: 0o700 });
      const fileOf = (path: string): string => {
        if (!DATA_FILE.test(path)) throw new Error("institution exit file outside the package");
        return join(attempt, path);
      };
      return {
        async create(path) {
          await writeFile(fileOf(path), "", { flag: "wx", mode: 0o600 });
        },
        async append(path, text) {
          await appendFile(fileOf(path), text, { encoding: "utf8", mode: 0o600 });
        },
        async commit(manifestJson, manifestSha256) {
          if (!SHA256.test(manifestSha256) || sha256(manifestJson) !== manifestSha256) {
            throw new Error("institution exit manifest hash");
          }
          await writeFile(join(attempt, "manifest.json"), manifestJson, {
            flag: "wx",
            mode: 0o600,
            flush: true,
          });
          await writeFile(join(attempt, "manifest.json.sha256"), `${manifestSha256}\n`, {
            flag: "wx",
            mode: 0o600,
            flush: true,
          });
          const target = join(root, manifestSha256);
          try {
            await rename(attempt, target);
          } catch (error) {
            // The same manifest hash is the same package: keep the one there.
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
            if (await whole(exitId, target, manifestSha256)) {
              await rm(attempt, { recursive: true, force: true });
              return;
            }
            // A directory of that name that is not a whole package (a crash
            // lost one of its data files) is moved aside and removed, so the
            // package just written takes its place.
            const spoiled = join(root, `.spoiled-${randomUUID()}`);
            await rename(target, spoiled);
            await rm(spoiled, { recursive: true, force: true });
            await rename(attempt, target);
          }
        },
        async abort() {
          await rm(attempt, { recursive: true, force: true }).catch(() => undefined);
        },
      };
    },
  };
}
