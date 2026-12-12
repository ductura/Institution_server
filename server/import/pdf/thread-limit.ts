// POGON-RENDER-WORKER: how many PDF import threads this process may run at
// once, from the CPU its service gets, never more than PDF_THREAD_CEILING. With
// the worker in its own Render service the API keeps its CPU for requests, and a
// PDF thread more than that CPU would only take it back from the event loop.
// navigator.hardwareConcurrency (libuv's available parallelism) follows the CPU
// affinity (a Docker cpuset) but not a CPU quota (a Render plan, `--cpus`), so
// the quota of the process's cgroup, v2 or v1, lowers it as well.
import { readFileSync } from "node:fs";

/** The most PDF threads at once: each may hold its heap limit (worker.ts), so memory caps it too. */
export const PDF_THREAD_CEILING = 4;

/** The cgroup files of a CPU quota: v2 first, then the two mount names of v1. */
export const CGROUP_CPU_MAX = "/sys/fs/cgroup/cpu.max";
export const CGROUP_V1_DIRECTORIES = ["/sys/fs/cgroup/cpu", "/sys/fs/cgroup/cpu,cpuacct"] as const;

type ReadText = (path: string) => string | null;

const readText: ReadText = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const positive = (text: string | undefined): number | null => {
  if (text === undefined || !/^\d{1,15}$/u.test(text)) return null;
  const value = Number(text);
  return value > 0 ? value : null;
};

/**
 * The CPU quota of the cgroup in whole CPUs (rounded up, at least 1), or
 * `null` when none is set or none can be read: cgroup v2 `cpu.max` is
 * "<quota> <period>" or "max <period>", v1 `cpu.cfs_quota_us` is -1 without one.
 */
export function cgroupCpuQuota(read: ReadText = readText): number | null {
  const v2 = read(CGROUP_CPU_MAX);
  if (v2 !== null) {
    const [quota, period] = v2.trim().split(/\s+/u);
    const q = positive(quota);
    const p = positive(period);
    return q !== null && p !== null ? Math.max(1, Math.ceil(q / p)) : null;
  }
  for (const directory of CGROUP_V1_DIRECTORIES) {
    const quota = read(`${directory}/cpu.cfs_quota_us`);
    if (quota === null) continue;
    const q = positive(quota.trim());
    const p = positive(read(`${directory}/cpu.cfs_period_us`)?.trim());
    return q !== null && p !== null ? Math.max(1, Math.ceil(q / p)) : null;
  }
  return null;
}

/**
 * The PDF thread limit for `parallelism` CPUs the process may run on and a
 * cgroup quota of `quota` CPUs (`null`: none): the smaller of the two, at least
 * one thread and at most PDF_THREAD_CEILING. A value that is not a positive
 * number counts as one CPU.
 */
export function pdfThreadLimit(parallelism: number, quota: number | null): number {
  const cpus = Number.isFinite(parallelism) && parallelism >= 1 ? Math.floor(parallelism) : 1;
  const budget = quota === null ? cpus : Math.min(cpus, quota);
  return Math.min(PDF_THREAD_CEILING, Math.max(1, budget));
}

/** This process's limit, read once on the first PDF import. */
let processLimit: number | null = null;
export function processPdfThreadLimit(): number {
  processLimit ??= pdfThreadLimit(navigator.hardwareConcurrency, cgroupCpuQuota());
  return processLimit;
}
