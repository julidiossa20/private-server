import { execFile } from "node:child_process";
import { access, constants, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  readLsblk,
  type SmartReport,
  type SmartSummary,
  smartArgs,
  smartAttempts,
  smartReportPath,
  summarizeSmart,
} from "./disk-inventory.js";

// Root oneshot (private-server-smart.service): read-only SMART queries, never writes to a disk.
const smartctl = "/usr/sbin/smartctl";

function run(args: string[]) {
  return new Promise<{ code: number; stdout: string }>((resolve) => {
    execFile(smartctl, args, { timeout: 20000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      const code = error && typeof error.code === "number" ? error.code : error ? 255 : 0;
      resolve({ code, stdout: String(stdout ?? "") });
    });
  });
}

export async function probe(id: string, transport?: string): Promise<SmartSummary> {
  let last: SmartSummary = { available: false, message: "Sin respuesta SMART.", warnings: [] };
  for (const type of smartAttempts(transport)) {
    const { code, stdout } = await run(smartArgs(id, type));
    let json: unknown;
    try {
      json = JSON.parse(stdout);
    } catch {
      continue;
    }
    const summary = summarizeSmart(json, type);
    if (summary.available) return summary;
    if (/standby|sleep/i.test(summary.message ?? ""))
      return { ...summary, message: "Disco en reposo; no se despierta para leer SMART." };
    // Bits 0 and 1: the command or the device type was rejected; try the next bridge type.
    last = summary;
    if ((code & 3) === 0) break;
  }
  return last;
}

async function main() {
  const available = await access(smartctl, constants.X_OK).then(
    () => true,
    () => false,
  );
  const disks = await readLsblk();
  const report: SmartReport = { checkedAt: new Date().toISOString(), smartctl: available, disks: [] };
  for (const disk of disks)
    report.disks.push({
      id: disk.id,
      smart: available
        ? await probe(disk.id, disk.transport)
        : { available: false, message: "smartmontools no está instalado.", warnings: [] },
    });
  await mkdir(dirname(smartReportPath), { recursive: true, mode: 0o750 });
  await writeFile(smartReportPath + ".next", JSON.stringify(report), { mode: 0o640 });
  await rename(smartReportPath + ".next", smartReportPath);
}

if (process.argv[1]?.endsWith("smart-probe.js"))
  main().catch(() => {
    console.error("No se pudo leer SMART.");
    process.exitCode = 1;
  });
