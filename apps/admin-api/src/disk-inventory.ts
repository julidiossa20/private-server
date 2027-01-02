import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { z } from "zod";

// Read-only inventory of every physical disk, including unmounted and unformatted ones.
export const lsblkArgs = [
  "-J",
  "-b",
  "-o",
  "NAME,KNAME,TYPE,MODEL,VENDOR,SERIAL,WWN,SIZE,TRAN,HOTPLUG,ROTA,FSTYPE,UUID,LABEL,MOUNTPOINTS,PTTYPE",
] as const;
export const smartReportPath = "/run/private-server-smart/report.json";
export const deviceName =
  /^(?:sd[a-z]{1,3}|nvme\d{1,3}n\d{1,3}|mmcblk\d{1,3}|vd[a-z]{1,3}|hd[a-z]{1,3})$/;

const text = z
  .string()
  .nullish()
  .transform((value) => value?.trim().slice(0, 200) || undefined);
const flag = z
  .union([z.boolean(), z.string(), z.number()])
  .nullish()
  .transform((value) => value === true || value === "1" || value === 1);
const size = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  });
type RawDevice = {
  name?: string;
  kname?: string;
  type?: string;
  model?: string;
  vendor?: string;
  serial?: string;
  wwn?: string;
  size: number;
  tran?: string;
  hotplug: boolean;
  rota: boolean;
  fstype?: string;
  uuid?: string;
  label?: string;
  mountpoints: string[];
  pttype?: string;
  children: RawDevice[];
};
const device: z.ZodType<RawDevice, unknown> = z.lazy(() =>
  z.object({
    name: text,
    kname: text,
    type: text,
    model: text,
    vendor: text,
    serial: text,
    wwn: text,
    size,
    tran: text,
    hotplug: flag,
    rota: flag,
    fstype: text,
    uuid: text,
    label: text,
    mountpoints: z
      .array(z.string().nullable())
      .nullish()
      .transform((items) => (items ?? []).filter((item): item is string => Boolean(item))),
    pttype: text,
    children: z
      .array(device)
      .max(256)
      .nullish()
      .transform((items) => items ?? []),
  }),
);
const lsblkOutput = z.object({ blockdevices: z.array(device).max(256) });

export type DiskRole = "sistema" | "almacenamiento" | "importación" | "en uso" | "libre";
export type SmartSummary = {
  available: boolean;
  passed?: boolean;
  temperature?: number;
  powerOnHours?: number;
  reallocated?: number;
  pending?: number;
  uncorrectable?: number;
  powerCycles?: number;
  deviceType?: string;
  model?: string;
  serial?: string;
  message?: string;
  warnings: string[];
};
export type InventoryPartition = {
  id: string;
  fs?: string;
  uuid?: string;
  label?: string;
  capacity: number;
  mountpoints: string[];
  role: DiskRole;
};
export type InventoryDisk = {
  id: string;
  model?: string;
  vendor?: string;
  serial?: string;
  wwn?: string;
  uuid?: string;
  fs?: string;
  capacity: number;
  transport?: string;
  external: boolean;
  rotational: boolean;
  partitionTable?: string;
  mountpoints: string[];
  partitions: InventoryPartition[];
  role: DiskRole;
  unformatted: boolean;
  sharedSerial: boolean;
  smart?: SmartSummary;
};

const rank: DiskRole[] = ["libre", "en uso", "importación", "almacenamiento", "sistema"];
const strongest = (roles: DiskRole[]) =>
  roles.reduce<DiskRole>(
    (best, role) => (rank.indexOf(role) > rank.indexOf(best) ? role : best),
    "libre",
  );

function roleOf(mountpoints: string[], uuid: string | undefined, storageUuid?: string): DiskRole {
  if (mountpoints.some((m) => m === "/" || m === "[SWAP]" || m.startsWith("/boot"))) return "sistema";
  if (
    (storageUuid && uuid === storageUuid) ||
    mountpoints.some((m) => m.startsWith("/mnt/private-storage"))
  )
    return "almacenamiento";
  if (mountpoints.some((m) => m.startsWith("/srv/private-server/imports"))) return "importación";
  return mountpoints.length ? "en uso" : "libre";
}

// Mount points of LVM, LUKS or RAID members hang below the partition that holds them.
function nestedMounts(item: RawDevice): string[] {
  return [...item.mountpoints, ...item.children.flatMap(nestedMounts)];
}
function nestedRoles(item: RawDevice, storageUuid?: string): DiskRole[] {
  return [
    roleOf(item.mountpoints, item.uuid, storageUuid),
    ...item.children.flatMap((child) => nestedRoles(child, storageUuid)),
  ];
}

const clean = (value?: string) => value?.replaceAll("_", " ").replace(/\s+/g, " ").trim() || undefined;

export function parseLsblk(json: unknown, options: { storageUuid?: string } = {}): InventoryDisk[] {
  const parsed = lsblkOutput.parse(json);
  const disks = parsed.blockdevices
    .filter((item) => item.type === "disk" && deviceName.test(item.kname ?? item.name ?? ""))
    .map((item): InventoryDisk => {
      const id = item.kname ?? item.name ?? "";
      const partitions = item.children
        .filter((child) => child.type === "part")
        .map((child) => {
          const mounts = nestedMounts(child);
          return {
            id: child.kname ?? child.name ?? "",
            fs: child.fstype,
            uuid: child.uuid,
            label: child.label,
            capacity: child.size,
            mountpoints: mounts,
            role: strongest(nestedRoles(child, options.storageUuid)),
          };
        });
      const mountpoints = nestedMounts(item);
      const role = strongest([
        ...nestedRoles(item, options.storageUuid),
        ...partitions.map((part) => part.role),
      ]);
      return {
        id,
        model: clean(item.model),
        vendor: clean(item.vendor),
        serial: item.serial,
        wwn: item.wwn,
        uuid: item.uuid,
        fs: item.fstype,
        capacity: item.size,
        transport: item.tran,
        external: item.tran === "usb" || item.hotplug,
        rotational: item.rota,
        partitionTable: item.pttype,
        mountpoints,
        partitions,
        role,
        unformatted: !item.fstype && !item.pttype && !partitions.length && !item.children.length,
        sharedSerial: false,
      };
    });
  // USB-SATA bridges often report the same serial for every bay; it cannot identify a disk.
  const counts = new Map<string, number>();
  for (const disk of disks) if (disk.serial) counts.set(disk.serial, (counts.get(disk.serial) ?? 0) + 1);
  for (const disk of disks)
    disk.sharedSerial = Boolean(disk.serial && (counts.get(disk.serial) ?? 0) > 1);
  return disks;
}

export function readLsblk(options: { storageUuid?: string } = {}) {
  return new Promise<InventoryDisk[]>((resolve, reject) => {
    execFile(
      "/usr/bin/lsblk",
      [...lsblkArgs],
      { timeout: 15000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolve(parseLsblk(JSON.parse(stdout), options));
        } catch (cause) {
          reject(cause);
        }
      },
    );
  });
}

/**
 * smartctl device types tried in order. USB bridges (JMicron, ASMedia, Realtek) usually need SAT.
 * jmb39x is never used: it writes a sector of the disk to talk to the port multiplier.
 */
export function smartAttempts(transport?: string): (string | undefined)[] {
  return transport === "usb" ? [undefined, "sat", "sat,12", "usbjmicron"] : [undefined];
}

export function smartArgs(id: string, type?: string) {
  if (!deviceName.test(id)) throw Error("invalid device");
  if (type !== undefined && !["sat", "sat,12", "usbjmicron"].includes(type)) throw Error("invalid type");
  return ["-j", "-n", "standby", "-i", "-H", "-A", ...(type ? ["-d", type] : []), "/dev/" + id];
}

const smartJson = z
  .object({
    smart_status: z.object({ passed: z.boolean().optional() }).passthrough().optional(),
    temperature: z.object({ current: z.number().optional() }).passthrough().optional(),
    power_on_time: z.object({ hours: z.number().optional() }).passthrough().optional(),
    power_cycle_count: z.number().optional(),
    model_name: z.string().optional(),
    serial_number: z.string().optional(),
    device: z.object({ type: z.string().optional() }).passthrough().optional(),
    ata_smart_attributes: z
      .object({
        table: z
          .array(
            z
              .object({ id: z.number(), raw: z.object({ value: z.number() }).passthrough().optional() })
              .passthrough(),
          )
          .max(512),
      })
      .passthrough()
      .optional(),
    nvme_smart_health_information_log: z
      .object({
        temperature: z.number().optional(),
        power_on_hours: z.number().optional(),
        power_cycles: z.number().optional(),
        media_errors: z.number().optional(),
        critical_warning: z.number().optional(),
      })
      .passthrough()
      .optional(),
    smartctl: z
      .object({
        exit_status: z.number().optional(),
        messages: z.array(z.object({ string: z.string() }).passthrough()).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

export function summarizeSmart(json: unknown, deviceType?: string): SmartSummary {
  const parsed = smartJson.safeParse(json);
  if (!parsed.success)
    return { available: false, message: "Respuesta SMART no reconocida.", warnings: [] };
  const data = parsed.data;
  const attribute = (id: number) =>
    data.ata_smart_attributes?.table.find((row) => row.id === id)?.raw?.value;
  const nvme = data.nvme_smart_health_information_log;
  const passed = data.smart_status?.passed;
  const summary: SmartSummary = {
    available: passed !== undefined || Boolean(data.ata_smart_attributes || nvme),
    passed,
    temperature: data.temperature?.current ?? nvme?.temperature,
    powerOnHours: data.power_on_time?.hours ?? nvme?.power_on_hours,
    powerCycles: data.power_cycle_count ?? nvme?.power_cycles,
    reallocated: attribute(5),
    pending: attribute(197),
    uncorrectable: attribute(198) ?? nvme?.media_errors,
    deviceType: deviceType ?? data.device?.type,
    model: data.model_name?.trim() || undefined,
    serial: data.serial_number?.trim() || undefined,
    warnings: [],
  };
  if (!summary.available)
    summary.message = data.smartctl?.messages?.[0]?.string.slice(0, 200) ?? "Sin datos SMART.";
  if (passed === false) summary.warnings.push("El autodiagnóstico SMART indica fallo.");
  if ((summary.reallocated ?? 0) > 0)
    summary.warnings.push("Sectores reasignados: " + summary.reallocated);
  if ((summary.pending ?? 0) > 0) summary.warnings.push("Sectores pendientes: " + summary.pending);
  if ((summary.uncorrectable ?? 0) > 0)
    summary.warnings.push("Errores sin corregir: " + summary.uncorrectable);
  if ((summary.temperature ?? 0) >= 55)
    summary.warnings.push("Temperatura alta: " + summary.temperature + " °C");
  if ((nvme?.critical_warning ?? 0) > 0) summary.warnings.push("Aviso crítico NVMe.");
  return summary;
}

const smartReport = z.object({
  checkedAt: z.string().max(40),
  smartctl: z.boolean(),
  disks: z
    .array(
      z.object({
        id: z.string().regex(deviceName),
        smart: z.object({
          available: z.boolean(),
          passed: z.boolean().optional(),
          temperature: z.number().optional(),
          powerOnHours: z.number().optional(),
          reallocated: z.number().optional(),
          pending: z.number().optional(),
          uncorrectable: z.number().optional(),
          powerCycles: z.number().optional(),
          deviceType: z.string().max(40).optional(),
          model: z.string().max(200).optional(),
          serial: z.string().max(200).optional(),
          message: z.string().max(200).optional(),
          warnings: z.array(z.string().max(200)).max(20),
        }),
      }),
    )
    .max(256),
});
export type SmartReport = z.infer<typeof smartReport>;

export async function readSmartReport(path = smartReportPath): Promise<SmartReport | undefined> {
  const parsed = smartReport.safeParse(JSON.parse(await readFile(path, "utf8").catch(() => "null")));
  return parsed.success ? parsed.data : undefined;
}

/** SMART data is matched by kernel name; the real serial from SMART replaces a bridge serial. */
export function mergeSmart(disks: InventoryDisk[], report?: SmartReport) {
  if (!report) return disks;
  return disks.map((disk) => {
    const smart = report.disks.find((item) => item.id === disk.id)?.smart;
    if (!smart) return disk;
    return {
      ...disk,
      smart,
      model: disk.model ?? smart.model,
      serial: disk.sharedSerial && smart.serial ? smart.serial : disk.serial,
      sharedSerial: disk.sharedSerial && !smart.serial,
    };
  });
}
