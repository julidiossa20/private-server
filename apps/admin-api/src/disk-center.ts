import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, opendir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type InventoryDisk, mergeSmart, readLsblk, readSmartReport } from "./disk-inventory.js";
import { inspectExternalStorage } from "./storage.js";

const read = (path: string) =>
  readFile(path, "utf8")
    .then((s) => s.trim())
    .catch(() => "");
const name = z
  .string()
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,100}$/u)
  .refine(
    (n) =>
      !/(?:password|secret|credencial|credential|token|keyfile|\.env|\.pem|\.key|\.sql|\.crt|\.pfx|\.conf|\.json|\.sqlite|\.bak)/i.test(
        n,
      ),
  );
export const diskQuery = z.strictObject({
  segments: z.array(name).max(10).default([]),
  measure: z.boolean().default(false),
  threshold: z.union([z.literal(80), z.literal(90), z.literal(95)]).optional(),
});
export const protectedPath = (s: string) =>
  /^(?:lost\+found|db|pg\d*|postgres.*|database|config.*|secrets?|ssl|tls|credentials?)$/i.test(s);
async function listDevices() {
  const entries = await readdir("/sys/class/block");
  return Promise.all(
    entries
      .filter((n) => /^(sd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/.test(n))
      .map(async (id) => {
        const root = "/sys/class/block/" + id;
        const meta = async (device: string) => {
          const key = await read("/sys/class/block/" + device + "/dev");
          const lines = await read("/run/udev/data/b" + key);
          const prop = (field: string) =>
            lines
              .split("\n")
              .find((x) => x.startsWith("E:" + field + "="))
              ?.split("=")[1];
          return {
            id: device,
            model: prop("ID_MODEL"),
            vendor: prop("ID_VENDOR"),
            serial: prop("ID_SERIAL_SHORT"),
            uuid: prop("ID_FS_UUID"),
            fs: prop("ID_FS_TYPE"),
            capacity: Number(await read("/sys/class/block/" + device + "/size")) * 512,
          };
        };
        const partitions = await Promise.all(
          entries.filter((n) => new RegExp("^" + id + "p?\\d+$").test(n)).map(meta),
        );
        const usb =
          (await readFile("/sys/class/block/" + id + "/device/uevent", "utf8").catch(() => "")).includes(
            "usb:",
          ) ||
          (await import("node:fs/promises"))
            .realpath(root)
            .then((p) => p.includes("/usb"))
            .catch(() => false);
        return { ...(await meta(id)), external: await usb, partitions };
      }),
  );
}
/** lsblk lists every disk (also unmounted or blank); sysfs is the fallback when it is unavailable. */
async function detectDisks(storageUuid?: string): Promise<InventoryDisk[]> {
  const listed = await readLsblk({ storageUuid }).catch(() => []);
  if (listed.length) return listed;
  return (await listDevices()).map(({ partitions, ...item }) => {
    const parts = partitions.map((part) => ({
      id: part.id,
      fs: part.fs,
      uuid: part.uuid,
      capacity: part.capacity,
      mountpoints: [],
      role: storageUuid && part.uuid === storageUuid ? ("almacenamiento" as const) : ("libre" as const),
    }));
    return {
      ...item,
      rotational: false,
      mountpoints: [],
      partitions: parts,
      role: parts.some((part) => part.role === "almacenamiento") ? "almacenamiento" : "libre",
      unformatted: !item.fs && !parts.length,
      sharedSerial: false,
    };
  });
}
function measure(fd: number) {
  return new Promise<number>((resolve, reject) => {
    execFile(
      "/usr/bin/du",
      ["-sx", "--block-size=1", "--", "/proc/" + process.pid + "/fd/" + fd + "/."],
      { timeout: 20000, maxBuffer: 16384 },
      (err, out) => (err ? reject(err) : resolve(Number.parseInt(out, 10))),
    );
  });
}
export async function inspectDisk(state: string, query: z.infer<typeof diskQuery>) {
  const disk = await inspectExternalStorage();
  const disks = await detectDisks(disk.uuid);
  const smart = await readSmartReport();
  const file = join(state, ".inventory.json");
  const old = z
    .object({
      events: z.array(z.object({ at: z.string(), message: z.string() })),
      identity: z.string(),
      threshold: z.number(),
      bucket: z.number(),
    })
    .safeParse(JSON.parse((await read(file)) || "null"));
  const threshold = query.threshold ?? old.data?.threshold ?? 80;
  const percentage =
    disk.total && disk.free != null
      ? Math.round(((disk.total - disk.free - (disk.reserved ?? 0)) * 100) / disk.total)
      : 0;
  const bucket = [95, 90, 80].find((v) => percentage >= v) ?? 0;
  const events = old.data?.events ?? [];
  const identity = disk.uuid ?? disk.state;
  if (
    identity !== old.data?.identity ||
    bucket !== old.data.bucket ||
    query.threshold ||
    !query.segments.length
  ) {
    const last = events.at(-1);
    if (
      !last ||
      identity !== old.data?.identity ||
      bucket !== old.data?.bucket ||
      query.threshold ||
      Date.now() - Date.parse(last.at) > 86400000
    ) {
      events.push({
        at: new Date().toISOString(),
        message: disk.state + " · " + percentage + " % · aviso al " + threshold + " %",
      });
      await writeFile(
        file + ".next",
        JSON.stringify({ events: events.slice(-100), identity, threshold, bucket }),
        { mode: 0o600 },
      );
      await rename(file + ".next", file);
    }
  }
  const items: {
    name: string;
    folder: boolean;
    mode: string;
    modified: string;
    bytes?: number;
    locked: boolean;
  }[] = [];
  const result = {
    disks: mergeSmart(disks, smart),
    smartCheckedAt: smart?.checkedAt,
    smartctl: smart?.smartctl,
    events,
    percentage,
    threshold,
    items,
    bytes: undefined as number | undefined,
    limited: false,
  };
  if (!disk.uuid || !disk.path || disk.fs !== "ext4") return result;
  const root = await open(disk.path, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  let current = root;
  try {
    const dev = (await root.stat()).dev;
    if (dev === (await lstat("/")).dev) throw Error();
    for (const segment of query.segments) {
      if (protectedPath(segment)) throw Error();
      const next = await open(
        join("/proc/self/fd", String(current.fd), segment),
        constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      if (current !== root) await current.close();
      current = next;
      if ((await next.stat()).dev !== dev) throw Error();
    }
    if (query.measure) result.bytes = await measure(current.fd);
    const base = "/proc/self/fd/" + current.fd + "/.";
    const dir = await opendir(base);
    let count = 0;
    for await (const entry of dir) {
      if (++count > 300) {
        result.limited = true;
        break;
      }
      if (
        !name.safeParse(entry.name).success ||
        entry.isSymbolicLink() ||
        !(entry.isDirectory() || entry.isFile())
      )
        continue;
      const stat = await lstat(join(base, entry.name));
      if (stat.dev !== dev || (!stat.isDirectory() && !stat.isFile())) continue;
      items.push({
        name: entry.name,
        folder: stat.isDirectory(),
        mode: (stat.mode & 511).toString(8),
        modified: stat.mtime.toISOString(),
        bytes: stat.isFile() ? stat.size : undefined,
        locked: protectedPath(entry.name),
      });
    }
    items.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
    if ((await inspectExternalStorage()).uuid !== disk.uuid) throw Error();
    return result;
  } finally {
    if (current !== root) await current.close();
    await root.close();
  }
}
