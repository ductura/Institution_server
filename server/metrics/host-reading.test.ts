import { describe, expect, it } from "vitest";

import {
  diskOf,
  HOST_DISK_PATH,
  HOST_FILES,
  parseByteCount,
  parseCores,
  parseCpuMax,
  parseCpuTicks,
  parseKilobytes,
  parseLoad,
  parseNetDev,
  parseUptime,
  readHost,
  readHostFile,
  statHostDisk,
  type HostFile,
} from "./host-reading.ts";

// SRV-INFRA-METRIKE: the numbers of /proc and of the cgroup. The texts are
// invented in the formats of Linux; no file of the test machine is read
// except through readHostFile over paths that do not exist.
const CPUINFO =
  "processor\t: 0\nmodel name\t: x\n\nprocessor\t: 1\n\nprocessor\t: 2\n\nprocessor\t: 3\n";
const STAT = "cpu  100 5 50 800 20 3 2 0 7 0\ncpu0 25 1 12 200 5 1 0 0 0 0\nintr 1\n";
const MEMINFO = "MemTotal:        8000000 kB\nMemFree:  100 kB\nMemAvailable:    5000000 kB\n";
// SRV-INFRA-METRIKE-PROSIRENJE: /proc/net/dev with invented interfaces and counters.
const NET_DEV = [
  "Inter-|   Receive                                                |  Transmit",
  " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
  "    lo: 9000000    1448    0    0    0     0          0         0  9000000    1448    0    0    0     0       0          0",
  "  eth0: 1000    10    0    0    0     0          0         0  2000    20    0    0    0     0       0          0",
  "  eth1:500 5 0 0 0 0 0 0 700 7 0 0 0 0 0 0",
  "",
].join("\n");
const DISK = { bsize: 4096, blocks: 1000, bfree: 250 };
const STATUS = "Name:\tnode\nVmPeak:\t 900000 kB\nVmRSS:\t  153600 kB\nThreads:\t11\n";

describe("parsing the host files", () => {
  it("reads cores, ticks, load, memory, limits and uptime", () => {
    expect(parseCores(CPUINFO)).toBe(4);
    // busy = 100 + 5 + 50 + 3 + 2 + 0 = 160; total = 980 (guest columns not added again).
    expect(parseCpuTicks(STAT)).toEqual({ busy: 160, total: 980 });
    expect(parseLoad("0.42 0.37 0.31 2/345 6789\n")).toEqual([0.42, 0.37, 0.31]);
    expect(parseKilobytes(MEMINFO, "MemTotal")).toBe(8_000_000 * 1024);
    expect(parseKilobytes(MEMINFO, "MemAvailable")).toBe(5_000_000 * 1024);
    expect(parseKilobytes(STATUS, "VmRSS")).toBe(153_600 * 1024);
    expect(parseCpuMax("200000 100000\n")).toBe(2);
    expect(parseCpuMax("50000 100000")).toBe(0.5);
    expect(parseByteCount("2147483648\n")).toBe(2_147_483_648);
    expect(parseUptime("86400.93 300000.12\n")).toBe(86_400);
  });

  it("no limit, another format or a number out of range is null", () => {
    expect(parseCores("")).toBeNull();
    expect(parseCpuTicks("intr 1\n")).toBeNull();
    expect(parseCpuTicks("cpu  1 2\n")).toBeNull();
    expect(parseLoad("0.1 x 0.3")).toBeNull();
    expect(parseLoad("-1 0.2 0.3")).toBeNull();
    expect(parseKilobytes(MEMINFO, "SwapTotal")).toBeNull();
    expect(parseCpuMax("max 100000\n")).toBeNull();
    expect(parseCpuMax("100 0")).toBeNull();
    expect(parseByteCount("max\n")).toBeNull();
    expect(parseByteCount("99999999999999999999")).toBeNull();
    expect(parseUptime("never")).toBeNull();
  });
});

describe("disk and network (SRV-INFRA-METRIKE-PROSIRENJE)", () => {
  it("sums the byte counters of every interface but loopback", () => {
    expect(parseNetDev(NET_DEV)).toEqual({ received: 1500, sent: 2700 });
  });

  it("only loopback, another format or a counter out of range is null", () => {
    const loopback = NET_DEV.split("\n").slice(0, 3).join("\n");
    expect(parseNetDev(loopback)).toBeNull();
    expect(parseNetDev("")).toBeNull();
    expect(parseNetDev("  eth0: 1 2 3\n")).toBeNull();
    expect(parseNetDev("  eth0: x 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n")).toBeNull();
    const huge = "  eth0: 9007199254740991 0 0 0 0 0 0 0 1 0 0 0 0 0 0 0\n";
    expect(parseNetDev(`${huge}${huge.replace("eth0", "eth1")}`)).toBeNull();
  });

  it("a statfs gives total and used bytes, used as blocks less free (as df)", () => {
    expect(diskOf(DISK)).toEqual({ total: 4_096_000, used: 3_072_000 });
    expect(diskOf({ bsize: 4096, blocks: 0, bfree: 0 })).toEqual({ total: 0, used: 0 });
  });

  it("a statfs out of range is null", () => {
    expect(diskOf({ bsize: 0, blocks: 10, bfree: 1 })).toBeNull();
    expect(diskOf({ bsize: 4096, blocks: 10, bfree: 11 })).toBeNull();
    expect(diskOf({ bsize: 4096, blocks: -1, bfree: 0 })).toBeNull();
    expect(diskOf({ bsize: 4096, blocks: Number.NaN, bfree: 0 })).toBeNull();
    expect(diskOf({ bsize: 2 ** 30, blocks: 2 ** 30, bfree: 0 })).toBeNull();
  });

  it("statHostDisk gives undefined for a path that does not exist", async () => {
    expect(await statHostDisk("/nonexistent-ductura-test/disk")()).toBeUndefined();
    expect(HOST_DISK_PATH).toBe("/");
  });
});

describe("one reading of the host", () => {
  const TEXTS: Record<HostFile, string> = {
    cpuinfo: CPUINFO,
    stat: STAT,
    loadavg: "1.5 1.0 0.5 1/2 3",
    meminfo: MEMINFO,
    uptime: "10.5 1.0",
    status: STATUS,
    cpuMax: "max 100000",
    memoryMax: "max",
    memoryCurrent: "734003200",
    netDev: NET_DEV,
  };

  it("gives every number of its files", async () => {
    expect(
      await readHost(
        async (file) => TEXTS[file],
        async () => DISK,
      ),
    ).toEqual({
      cores: 4,
      coreLimit: null,
      cpuTicks: { busy: 160, total: 980 },
      load1: 1.5,
      load5: 1,
      load15: 0.5,
      memoryTotalBytes: 8_000_000 * 1024,
      memoryAvailableBytes: 5_000_000 * 1024,
      memoryLimitBytes: null,
      memoryCurrentBytes: 734_003_200,
      uptimeSeconds: 10,
      residentBytes: 153_600 * 1024,
      diskTotalBytes: 4_096_000,
      diskUsedBytes: 3_072_000,
      networkBytes: { received: 1500, sent: 2700 },
    });
  });

  it("a file that is missing or rejects is null for its numbers, never an error", async () => {
    const reading = await readHost(
      async (file) => {
        if (file === "stat") throw new Error("EACCES /proc/stat");
        return file === "meminfo" ? undefined : TEXTS[file];
      },
      async () => {
        throw new Error("EACCES /");
      },
    );
    expect(reading.diskTotalBytes).toBeNull();
    expect(reading.diskUsedBytes).toBeNull();
    expect(reading.networkBytes).toEqual({ received: 1500, sent: 2700 });
    expect(reading.cpuTicks).toBeNull();
    expect(reading.memoryTotalBytes).toBeNull();
    expect(reading.cores).toBe(4);
  });

  it("readHostFile gives undefined for a file that does not exist", async () => {
    const missing = Object.fromEntries(
      Object.keys(HOST_FILES).map((file) => [file, `/nonexistent-ductura-test/${file}`]),
    ) as Record<HostFile, string>;
    const reading = await readHost(
      readHostFile(missing),
      statHostDisk("/nonexistent-ductura-test/disk"),
    );
    expect(Object.values(reading).every((value) => value === null)).toBe(true);
  });

  it("reads only the files of /proc and of the cgroup", () => {
    for (const path of Object.values(HOST_FILES)) {
      expect(path).toMatch(/^\/(proc|sys\/fs\/cgroup)\//u);
    }
  });
});
