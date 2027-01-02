import { execFile } from "node:child_process";
import { readdir, readFile, statfs } from "node:fs/promises";
import { cpus, freemem, hostname, platform, release, totalmem, uptime } from "node:os";
import { promisify } from "node:util";

const exec = promisify(execFile);
const runningOnLinux = platform() === "linux";
let previousCpu: { idle: number; total: number } | undefined;

function sampleCpu() {
  const sample = { idle: 0, total: 0 };
  for (const cpu of cpus()) {
    sample.idle += cpu.times.idle;
    sample.total += Object.values(cpu.times).reduce((sum, value) => sum + value, 0);
  }
  const previous = previousCpu;
  previousCpu = sample;
  if (!previous || sample.total <= previous.total) return null;
  return Math.round(100 * (1 - (sample.idle - previous.idle) / (sample.total - previous.total)));
}

async function serviceState(unit: string) {
  if (!runningOnLinux) return "desconocido";
  try {
    const { stdout } = await exec(
      "/usr/bin/systemctl",
      ["show", unit, "-p", "LoadState", "-p", "ActiveState"],
      {
        timeout: 1500,
        maxBuffer: 4096,
      },
    );
    if (stdout.includes("LoadState=not-found")) return "no disponible";
    if (stdout.includes("ActiveState=active")) return "operativo";
    if (stdout.includes("ActiveState=inactive")) return "detenido";
    if (stdout.includes("ActiveState=failed")) return "degradado";
    return "desconocido";
  } catch {
    return "desconocido";
  }
}

async function linuxStats() {
  if (!runningOnLinux)
    return { os: platform(), temperatures: [], swap: null, memoryAvailable: freemem() };
  const [releaseInfo, memoryInfo, entries] = await Promise.all([
    readFile("/etc/os-release", "utf8").catch(() => ""),
    readFile("/proc/meminfo", "utf8").catch(() => ""),
    readdir("/sys/class/thermal").catch(() => []),
  ]);
  const readMemory = (name: string) => {
    const value = new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(memoryInfo)?.[1];
    return value ? Number(value) * 1024 : null;
  };
  const temperatures = await Promise.all(
    entries
      .filter((item) => /^thermal_zone\d+$/.test(item))
      .slice(0, 12)
      .map(async (item) => {
        const path = `/sys/class/thermal/${item}`;
        try {
          const [type, value] = await Promise.all([
            readFile(`${path}/type`, "utf8"),
            readFile(`${path}/temp`, "utf8"),
          ]);
          const celsius = Number(value.trim()) / 1000;
          return Number.isFinite(celsius) ? { type: type.trim(), celsius } : null;
        } catch {
          return null;
        }
      }),
  );
  return {
    os: /^PRETTY_NAME="?([^"\n]+)"?/m.exec(releaseInfo)?.[1] ?? platform(),
    temperatures: temperatures.filter((value) => value !== null),
    swap: { total: readMemory("SwapTotal"), free: readMemory("SwapFree") },
    memoryAvailable: readMemory("MemAvailable"),
  };
}

async function collect() {
  const [linux, filesystem, docker, nginx, ssh, executor, updater] = await Promise.all([
    linuxStats(),
    statfs(runningOnLinux ? "/" : process.cwd()).catch(() => null),
    serviceState("docker.service"),
    serviceState("private-server-nginx.service"),
    serviceState("ssh.service"),
    serviceState("private-server-executor.service"),
    serviceState("private-server-updater.path"),
  ]);
  return {
    hostname: hostname(),
    kernel: release(),
    uptime: uptime(),
    processor: cpus()[0]?.model ?? null,
    cores: cpus().length,
    cpuUsage: sampleCpu(),
    memory: { total: totalmem(), available: linux.memoryAvailable },
    os: linux.os,
    swap: linux.swap,
    temperatures: linux.temperatures,
    disk: filesystem
      ? { total: filesystem.blocks * filesystem.bsize, free: filesystem.bavail * filesystem.bsize }
      : null,
    services: { docker, nginx, ssh, executor, updater },
  };
}

let lastSample: { promise: ReturnType<typeof collect>; expires: number } | undefined;
export function getMetrics() {
  if (!lastSample || lastSample.expires < Date.now()) {
    lastSample = { promise: collect(), expires: Date.now() + 15_000 };
  }
  return lastSample.promise;
}
