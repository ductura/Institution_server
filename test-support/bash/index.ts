import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

// The bash a test runs a workflow step with, the PATH it gets and the paths it
// prints. Off Windows this is plain `bash`, the PATH as on the runner and the
// path as printed, so CI is unchanged.
//
// On Windows `bash` resolves to the WSL stub in System32, which Windows searches
// before PATH. Git for Windows' bin/bash.exe and cmd/git.exe are launchers that
// put Git's own /usr/bin in front of PATH, so a test's stubs (gh, ssh, ssh-add)
// would lose to the real tools, and a step's git would reach the real network.
// So take the plain bash in <git>/usr/bin and the plain git in
// <git>/<mingw64|ucrt64>/bin, and order PATH as on a runner: the stubs, then the
// shell's tools and git, then the rest (where System32 would otherwise hand
// `bash` to WSL again). git names its exec path, <git>/<mingw64|ucrt64>/libexec/
// git-core. Without Git for Windows the test gets `bash` and fails loudly, never
// skips.
function gitTools(platform: NodeJS.Platform): { usrBin: string; gitBin: string } | undefined {
  if (platform !== "win32") return undefined;
  const git = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  if (git.status !== 0) return undefined;
  const execPath = git.stdout.trim();
  const usrBin = path.resolve(execPath, "../../../usr/bin");
  const gitBin = path.resolve(execPath, "../../bin");
  return existsSync(path.join(usrBin, "bash.exe")) && existsSync(path.join(gitBin, "git.exe"))
    ? { usrBin, gitBin }
    : undefined;
}

const TOOLS = gitTools(process.platform);

export const BASH = TOOLS === undefined ? "bash" : path.join(TOOLS.usrBin, "bash.exe");

/** PATH for a bash step: `first` (the stubs), the shell's tools and git, then the rest. */
export function bashPathVariable(first: string): string {
  const tools = TOOLS === undefined ? [] : [TOOLS.usrBin, TOOLS.gitBin];
  return [first, ...tools, process.env.PATH ?? ""].join(path.delimiter);
}

/** A path the step printed, as this process names it (/tmp/x is C:\...\x on Windows). */
export function nativePath(printed: string): string {
  if (TOOLS === undefined) return printed;
  const result = spawnSync(path.join(TOOLS.usrBin, "cygpath.exe"), ["-w", printed], {
    encoding: "utf8",
  });
  return result.status === 0 ? result.stdout.trim() : printed;
}
