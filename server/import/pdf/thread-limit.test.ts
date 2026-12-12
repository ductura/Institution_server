import { describe, expect, it } from "vitest";

import {
  CGROUP_CPU_MAX,
  cgroupCpuQuota,
  PDF_THREAD_CEILING,
  pdfThreadLimit,
  processPdfThreadLimit,
} from "./thread-limit.ts";

const files =
  (table: Record<string, string>) =>
  (path: string): string | null =>
    Object.hasOwn(table, path) ? table[path]! : null;

describe("pdfThreadLimit", () => {
  it("follows the CPUs of the service, not a fixed two", () => {
    // Docker cpuset web=0: one CPU, one thread (was two whatever the CPU).
    expect(pdfThreadLimit(1, null)).toBe(1);
    expect(pdfThreadLimit(2, null)).toBe(2);
    expect(pdfThreadLimit(3, null)).toBe(3);
  });

  it("never goes above the ceiling the threads' heap limits allow", () => {
    expect(PDF_THREAD_CEILING).toBe(4);
    expect(pdfThreadLimit(4, null)).toBe(4);
    expect(pdfThreadLimit(64, null)).toBe(4);
  });

  it("is lowered by a CPU quota the parallelism does not see (a Render plan, --cpus)", () => {
    expect(pdfThreadLimit(16, 1)).toBe(1);
    expect(pdfThreadLimit(16, 2)).toBe(2);
    // A quota above the CPUs the process may run on changes nothing.
    expect(pdfThreadLimit(2, 8)).toBe(2);
  });

  it("keeps one thread for a parallelism that is not a positive number", () => {
    for (const bad of [0, -3, Number.NaN, Number.POSITIVE_INFINITY, 0.4]) {
      expect(pdfThreadLimit(bad, null)).toBe(1);
    }
    expect(pdfThreadLimit(2.9, null)).toBe(2);
  });
});

describe("cgroupCpuQuota", () => {
  it("reads a cgroup v2 quota in whole CPUs, rounded up", () => {
    expect(cgroupCpuQuota(files({ [CGROUP_CPU_MAX]: "50000 100000\n" }))).toBe(1);
    expect(cgroupCpuQuota(files({ [CGROUP_CPU_MAX]: "100000 100000\n" }))).toBe(1);
    expect(cgroupCpuQuota(files({ [CGROUP_CPU_MAX]: "150000 100000\n" }))).toBe(2);
    expect(cgroupCpuQuota(files({ [CGROUP_CPU_MAX]: "200000 100000" }))).toBe(2);
  });

  it("has no quota for cgroup v2 'max'", () => {
    expect(cgroupCpuQuota(files({ [CGROUP_CPU_MAX]: "max 100000\n" }))).toBeNull();
  });

  it("reads a cgroup v1 quota from either mount name; -1 is none", () => {
    expect(
      cgroupCpuQuota(
        files({
          "/sys/fs/cgroup/cpu/cpu.cfs_quota_us": "300000\n",
          "/sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000\n",
        }),
      ),
    ).toBe(3);
    expect(
      cgroupCpuQuota(
        files({
          "/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us": "50000",
          "/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_period_us": "100000",
        }),
      ),
    ).toBe(1);
    expect(
      cgroupCpuQuota(
        files({
          "/sys/fs/cgroup/cpu/cpu.cfs_quota_us": "-1\n",
          "/sys/fs/cgroup/cpu/cpu.cfs_period_us": "100000\n",
        }),
      ),
    ).toBeNull();
  });

  it("has no quota when nothing can be read or a file holds something else", () => {
    expect(cgroupCpuQuota(files({}))).toBeNull();
    for (const text of ["", "garbage", "0 100000", "50000 0", "50000", "1e5 100000"]) {
      expect(cgroupCpuQuota(files({ [CGROUP_CPU_MAX]: text }))).toBeNull();
    }
  });
});

it("gives this process a limit between one and the ceiling, the same on every call", () => {
  const limit = processPdfThreadLimit();
  expect(limit).toBeGreaterThanOrEqual(1);
  expect(limit).toBeLessThanOrEqual(PDF_THREAD_CEILING);
  expect(limit).toBeLessThanOrEqual(navigator.hardwareConcurrency);
  expect(processPdfThreadLimit()).toBe(limit);
});
