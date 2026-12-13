// SRV-INFRA-METRIKE (Ductus#2064): the numbers of the host and of the server
// process, read from the Linux files /proc and /sys/fs/cgroup (cgroup v2)
// with node:fs. Production code may not import node:os nor read process
// members outside its allow-list (scripts/lint-rules/dynamic-load.ts), and
// these files are what node:os reads anyway; in a container they also give
// the container's quota and limit, which node:os does not.
//
// Only numbers leave this file. A file that is missing (another system, no
// cgroup v2, no limit), unreadable or not in its format gives null for its
// numbers, never an error and never its text. No host name, address, user
// or environment value is read.
//
// SRV-INFRA-METRIKE-PROSIRENJE: the disk is the statfs of the server's root
// file system (total and used bytes, as df counts them) and the network the
// byte counters of /proc/net/dev (the process's network namespace, so the
// container's own) summed over every interface but loopback. No interface
// name, mount point or device leaves this file.
import { readFile, statfs } from "node:fs/promises";

/** Processor time since boot, in ticks: busy and all. */
export type CpuTicks = { readonly busy: number; readonly total: number };

/** Bytes over the network since the interfaces came up, loopback not counted. */
export type NetworkBytes = { readonly received: number; readonly sent: number };

/** One reading of the host and the process; null where it could not be read. */
export type HostReading = {
  readonly cores: number | null;
  readonly coreLimit: number | null;
  readonly cpuTicks: CpuTicks | null;
  readonly load1: number | null;
  readonly load5: number | null;
  readonly load15: number | null;
  readonly memoryTotalBytes: number | null;
  readonly memoryAvailableBytes: number | null;
  readonly memoryLimitBytes: number | null;
  /** The container's memory in use (cgroup memory.current); null outside a cgroup v2. */
  readonly memoryCurrentBytes: number | null;
  readonly uptimeSeconds: number | null;
  readonly residentBytes: number | null;
  readonly diskTotalBytes: number | null;
  readonly diskUsedBytes: number | null;
  readonly networkBytes: NetworkBytes | null;
};

/** The files a reading reads; tests pass other paths. */
export const HOST_FILES = {
  cpuinfo: "/proc/cpuinfo",
  stat: "/proc/stat",
  loadavg: "/proc/loadavg",
  meminfo: "/proc/meminfo",
  uptime: "/proc/uptime",
  status: "/proc/self/status",
  cpuMax: "/sys/fs/cgroup/cpu.max",
  memoryMax: "/sys/fs/cgroup/memory.max",
  memoryCurrent: "/sys/fs/cgroup/memory.current",
  netDev: "/proc/net/dev",
} as const;
export type HostFile = keyof typeof HOST_FILES;

/** The largest file a reading accepts; /proc/cpuinfo of a large host stays well below. */
const MAX_TEXT = 1 << 20;

const count = (value: number): number | null =>
  Number.isSafeInteger(value) && value >= 0 ? value : null;
const real = (value: number): number | null =>
  Number.isFinite(value) && value >= 0 ? value : null;
const decimal = (text: string | undefined): number =>
  text !== undefined && /^\d+(?:\.\d+)?$/u.test(text) ? Number(text) : Number.NaN;

/** Logical processors: the "processor" lines of /proc/cpuinfo. */
export function parseCores(text: string): number | null {
  const lines = text.match(/^processor\s*:/gmu)?.length ?? 0;
  return lines > 0 ? lines : null;
}

/** The first "cpu" line of /proc/stat: idle and iowait are not busy; guest is already in user. */
export function parseCpuTicks(text: string): CpuTicks | null {
  const line = /^cpu\s+([\d ]+)$/mu.exec(text)?.[1];
  if (line === undefined) return null;
  const fields = line.trim().split(/\s+/u).slice(0, 8).map(Number);
  if (fields.length < 4 || fields.some((field) => !Number.isSafeInteger(field))) return null;
  const total = fields.reduce((sum, field) => sum + field, 0);
  const idle = fields[3]! + (fields[4] ?? 0);
  return Number.isSafeInteger(total) ? { busy: total - idle, total } : null;
}

/** /proc/loadavg: the first three numbers. */
export function parseLoad(text: string): readonly [number, number, number] | null {
  const parts = text.trim().split(/\s+/u);
  const loads = parts.slice(0, 3).map((part) => real(decimal(part)));
  return loads.length === 3 && loads.every((load) => load !== null)
    ? (loads as [number, number, number])
    : null;
}

/** A "Key: <n> kB" line of /proc/meminfo or /proc/self/status, in bytes. */
export function parseKilobytes(text: string, key: string): number | null {
  const match = new RegExp(`^${key}:\\s+(\\d+) kB$`, "mu").exec(text);
  return match === null ? null : count(Number(match[1]) * 1024);
}

/** cgroup cpu.max "<quota> <period>" in cores; "max" (no quota) is null. */
export function parseCpuMax(text: string): number | null {
  const match = /^(\d+) (\d+)$/u.exec(text.trim());
  if (match === null) return null;
  const period = Number(match[2]);
  return period > 0 ? real(Number(match[1]) / period) : null;
}

/** A cgroup file of one byte count; "max" (no limit) is null. */
export function parseByteCount(text: string): number | null {
  const trimmed = text.trim();
  return /^\d+$/u.test(trimmed) ? count(Number(trimmed)) : null;
}

/** /proc/uptime: the first number, whole seconds. */
export function parseUptime(text: string): number | null {
  const value = real(decimal(text.trim().split(/\s+/u)[0]));
  return value === null ? null : count(Math.floor(value));
}

/**
 * /proc/net/dev: the received (first) and sent (ninth) byte counters summed
 * over every interface but loopback; null without one such line.
 */
export function parseNetDev(text: string): NetworkBytes | null {
  let received = 0;
  let sent = 0;
  let interfaces = 0;
  for (const line of text.split("\n")) {
    const match = /^\s*([^\s:]+):\s*(\d+(?:\s+\d+){15})\s*$/u.exec(line);
    if (match === null || match[1] === "lo") continue;
    const fields = match[2]!.split(/\s+/u).map(Number);
    received += fields[0]!;
    sent += fields[8]!;
    interfaces += 1;
  }
  if (interfaces === 0) return null;
  return Number.isSafeInteger(received) && Number.isSafeInteger(sent) ? { received, sent } : null;
}

/** The numbers of one statfs, as node:fs gives them. */
export type DiskStat = {
  readonly bsize: number;
  readonly blocks: number;
  readonly bfree: number;
};

/** Total and used bytes of a statfs (used = blocks less free blocks, as df); null when out of range. */
export function diskOf(stat: DiskStat): { total: number; used: number } | null {
  const { bsize, blocks, bfree } = stat;
  const counts = [bsize, blocks, bfree].map(Number);
  if (counts.some((value) => !Number.isSafeInteger(value) || value < 0)) return null;
  const [size, all, free] = counts as [number, number, number];
  if (size === 0 || free > all) return null;
  const total = count(all * size);
  const used = count((all - free) * size);
  return total === null || used === null ? null : { total, used };
}

/** The file system a reading measures: the server's root. */
export const HOST_DISK_PATH = "/";

export type StatDisk = () => Promise<DiskStat | undefined>;

/** statfs of HOST_DISK_PATH; undefined when it cannot. */
export function statHostDisk(path: string = HOST_DISK_PATH): StatDisk {
  return async () => {
    try {
      return await statfs(path);
    } catch {
      return undefined;
    }
  };
}

export type ReadText = (file: HostFile) => Promise<string | undefined>;

/** Reads one file of HOST_FILES as text; undefined when it cannot. */
export function readHostFile(paths: Readonly<Record<HostFile, string>> = HOST_FILES): ReadText {
  return async (file) => {
    try {
      const text = await readFile(paths[file], "utf8");
      return text.length <= MAX_TEXT ? text : undefined;
    } catch {
      return undefined;
    }
  };
}

/** One reading of every file and of the disk, in parallel; never rejects. */
export async function readHost(
  read: ReadText = readHostFile(),
  statDisk: StatDisk = statHostDisk(),
): Promise<HostReading> {
  const names = Object.keys(HOST_FILES) as HostFile[];
  const [texts, stat] = await Promise.all([
    Promise.all(names.map((name) => read(name).catch(() => undefined))),
    Promise.resolve()
      .then(statDisk)
      .catch(() => undefined),
  ]);
  const text = Object.fromEntries(names.map((name, i) => [name, texts[i]])) as Record<
    HostFile,
    string | undefined
  >;
  const of = <T>(file: HostFile, parse: (value: string) => T | null): T | null => {
    const value = text[file];
    if (typeof value !== "string") return null;
    try {
      return parse(value);
    } catch {
      return null;
    }
  };
  const load = of("loadavg", parseLoad);
  let disk: { total: number; used: number } | null = null;
  try {
    disk = stat === undefined ? null : diskOf(stat);
  } catch {
    disk = null;
  }
  return {
    cores: of("cpuinfo", parseCores),
    coreLimit: of("cpuMax", parseCpuMax),
    cpuTicks: of("stat", parseCpuTicks),
    load1: load?.[0] ?? null,
    load5: load?.[1] ?? null,
    load15: load?.[2] ?? null,
    memoryTotalBytes: of("meminfo", (value) => parseKilobytes(value, "MemTotal")),
    memoryAvailableBytes: of("meminfo", (value) => parseKilobytes(value, "MemAvailable")),
    memoryLimitBytes: of("memoryMax", parseByteCount),
    memoryCurrentBytes: of("memoryCurrent", parseByteCount),
    uptimeSeconds: of("uptime", parseUptime),
    residentBytes: of("status", (value) => parseKilobytes(value, "VmRSS")),
    diskTotalBytes: disk?.total ?? null,
    diskUsedBytes: disk?.used ?? null,
    networkBytes: of("netDev", parseNetDev),
  };
}
