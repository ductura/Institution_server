// PRAVO-IZVOZ-USTANOVA (M10.6-P02): the private directory of the exit
// packages. One package per exit, as the contract ductura-institution-exit-v1
// lays it out: <exitId>/manifest.json, <exitId>/manifest.json.sha256 (the hash
// is kept beside the manifest, never in it) and <exitId>/data/class-NN.jsonl.
// A run writes into <exitId>.partial and becomes the package in one rename,
// so nobody ever sees half a package, and a new run of a failed exit starts
// from an empty partial directory. A finished package is never written again.
// Directories are 0700 and files 0600: the package holds every row of the
// institution. Handing it over (channel, encryption) is P03.
import { mkdir, rename, rm, stat, writeFile, appendFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** The data files of the package; the contract's pattern, narrowed to one file per class. */
const DATA_FILE = /^data\/class-(0[1-9]|[12][0-9]|30)\.jsonl$/u;

export type InstitutionExitPackageWriter = {
  /** Appends text to one data file of the package (created empty by `create`). */
  append(path: string, text: string): Promise<void>;
  /** Creates an empty data file. */
  create(path: string): Promise<void>;
  /** Writes the manifest and its hash, then makes the package whole in one rename. */
  commit(manifestJson: string, manifestSha256: string): Promise<void>;
  /** Removes what this run wrote; never throws. */
  abort(): Promise<void>;
};

export type InstitutionExitStorage = {
  /** Starts a fresh package of this exit; refuses an exit whose package already exists. */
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

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export function institutionExitStorage(directory: string): InstitutionExitStorage {
  return {
    async open(exitId) {
      if (!isInstitutionExitDirectory(directory) || !UUID.test(exitId)) {
        throw new Error("institution exit storage unavailable");
      }
      const final = join(directory, exitId);
      const partial = join(directory, `${exitId}.partial`);
      if (await exists(final)) throw new Error("institution exit package exists");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await rm(partial, { recursive: true, force: true });
      await mkdir(join(partial, "data"), { recursive: true, mode: 0o700 });
      const fileOf = (path: string): string => {
        if (!DATA_FILE.test(path)) throw new Error("institution exit file outside the package");
        return join(partial, path);
      };
      return {
        async create(path) {
          await writeFile(fileOf(path), "", { flag: "wx", mode: 0o600 });
        },
        async append(path, text) {
          await appendFile(fileOf(path), text, { encoding: "utf8", mode: 0o600 });
        },
        async commit(manifestJson, manifestSha256) {
          await writeFile(join(partial, "manifest.json"), manifestJson, {
            flag: "wx",
            mode: 0o600,
            flush: true,
          });
          await writeFile(join(partial, "manifest.json.sha256"), `${manifestSha256}\n`, {
            flag: "wx",
            mode: 0o600,
            flush: true,
          });
          if (await exists(final)) throw new Error("institution exit package exists");
          await rename(partial, final);
        },
        async abort() {
          await rm(partial, { recursive: true, force: true }).catch(() => undefined);
        },
      };
    },
  };
}
