import { lstat, opendir, readdir, readFile, realpath, stat, statfs } from "node:fs/promises";
import { posix } from "node:path";
import { z } from "zod";

/** Host folder that Photos receives read-only; each mounted disk is a child. */
export const importsRoot = "/srv/private-server/imports";
export const storageRoot = "/mnt/private-storage";
const supported = new Set(["ext2", "ext3", "ext4", "vfat", "exfat", "ntfs", "ntfs3"]);
const systemPaths = new Set(["/", "/boot", "/boot/efi", "/usr", "/var", "/home", "/srv", "/etc"]);

export const volumeUuid = z
  .string()
  .regex(
    /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{4}-[0-9a-f]{4}|[0-9a-f]{16})$/i,
  );

export type BlockVolume = {
  name: string;
  majmin: string;
  disks: string[];
  fs?: string;
  uuid?: string;
  label?: string;
  model?: string;
  bus?: string;
  size: number;
};
export type MountRow = { majmin: string; path: string; source?: string; options: string[] };
export type ImportState =
  "disponible" | "montado" | "sistema" | "almacenamiento" | "en uso" | "no compatible" | "sin verificar";
export type ImportVolume = {
  uuid: string;
  device: string;
  label?: string;
  fs: string;
  model?: string;
  bus?: string;
  capacity: number;
  state: ImportState;
  folder?: string;
};

export function unescapeMountField(value: string) {
  return value.replace(/\\([0-7]{3})/g, (_, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

export function parseMountInfo(table: string): MountRow[] {
  const rows: MountRow[] = [];
  for (const line of table.split("\n")) {
    const [head, tail] = line.split(" - ");
    const fields = head?.split(" ") ?? [];
    if (!tail || !fields[2] || !fields[4]) continue;
    const [, source] = tail.split(" ");
    rows.push({
      majmin: fields[2],
      path: unescapeMountField(fields[4]),
      source: source?.startsWith("/dev/") ? posix.basename(source) : undefined,
      options: (fields[5] ?? "").split(","),
    });
  }
  return rows;
}

/** Folder name shown in Photos: readable label plus a stable short identity. */
export function importFolder(label: string | undefined, uuid: string) {
  const readable =
    (label ?? "")
      .normalize("NFKD")
      .replace(/[^\w.-]+/g, "-")
      .replace(/^[.-]+|-+$/g, "")
      .slice(0, 32) || "disco";
  return readable + "-" + uuid.replace(/-/g, "").slice(0, 8).toLowerCase();
}

export function mountOptions(fs: string) {
  const base = "ro,nosuid,nodev,noexec";
  if (fs === "ext3" || fs === "ext4") return { types: [fs], options: base + ",noload" };
  if (fs === "ext2") return { types: [fs], options: base };
  // Without Unix owners, files stay readable by the Photos container and never executable.
  const owners = base + ",uid=0,gid=0,fmask=0133,dmask=0022";
  if (fs === "vfat" || fs === "exfat") return { types: [fs], options: owners };
  if (fs === "ntfs" || fs === "ntfs3") return { types: ["ntfs3", "ntfs-3g"], options: owners };
  throw Error("Sistema de archivos no compatible.");
}

/**
 * Decides what may be mounted for import. Disks that hold the system, swap or the
 * registered storage are never offered, and unknown system layouts block every disk.
 */
export function classifyVolumes(
  volumes: BlockVolume[],
  mounts: MountRow[],
  context: { swaps: string[]; storageUuid?: string },
): ImportVolume[] {
  const byMajmin = new Map(volumes.map((v) => [v.majmin, v]));
  const byName = new Map(volumes.map((v) => [v.name, v]));
  const disksOf = (row: { majmin: string; source?: string }) =>
    byMajmin.get(row.majmin)?.disks ?? (row.source ? byName.get(row.source)?.disks : undefined);
  const system = new Set<string>();
  let rootKnown = false;
  for (const row of mounts) {
    if (!systemPaths.has(row.path)) continue;
    const disks = disksOf(row);
    if (row.path === "/" && disks?.length) rootKnown = true;
    for (const disk of disks ?? []) system.add(disk);
  }
  for (const swap of context.swaps) for (const disk of byName.get(swap)?.disks ?? []) system.add(disk);
  const storage = new Set(
    volumes.filter((v) => context.storageUuid && v.uuid === context.storageUuid).flatMap((v) => v.disks),
  );
  for (const row of mounts)
    if (row.path === storageRoot || row.path.startsWith(storageRoot + "/"))
      for (const disk of disksOf(row) ?? []) storage.add(disk);
  const result: ImportVolume[] = [];
  for (const volume of volumes) {
    if (!volume.uuid || !volume.fs || !volumeUuid.safeParse(volume.uuid).success) continue;
    const used = mounts.filter(
      (row) => row.majmin === volume.majmin || (row.source && row.source === volume.name),
    );
    const folder = used.map((row) => row.path).find((path) => posix.dirname(path) === importsRoot);
    const state: ImportState = volume.disks.some((d) => system.has(d))
      ? "sistema"
      : volume.disks.some((d) => storage.has(d))
        ? "almacenamiento"
        : folder && used.length === 1
          ? "montado"
          : used.length
            ? "en uso"
            : !supported.has(volume.fs)
              ? "no compatible"
              : rootKnown
                ? "disponible"
                : "sin verificar";
    result.push({
      uuid: volume.uuid,
      device: volume.name,
      label: volume.label,
      fs: volume.fs,
      model: volume.model,
      bus: volume.bus,
      capacity: volume.size,
      state,
      folder: folder ? posix.basename(folder) : undefined,
    });
  }
  return result.sort((a, b) => a.device.localeCompare(b.device));
}

function udevValue(data: string[], key: string) {
  const line = data.find((l) => l.startsWith("E:" + key + "="));
  const value = line?.slice(key.length + 3).trim();
  return value && /^[^\0\n]{1,120}$/.test(value) ? value : undefined;
}

async function readText(path: string) {
  return readFile(path, "utf8").catch(() => "");
}

/** Reads /sys and the udev database; it never opens block devices. */
export async function readBlockVolumes(): Promise<BlockVolume[]> {
  const names = (await readdir("/sys/class/block").catch(() => [] as string[])).filter(
    (n) => /^[\w.-]+$/.test(n) && !/^(?:loop|ram|zram|sr|fd|nbd)\d/.test(n),
  );
  const parents = new Map<string, string[]>();
  async function disksOf(name: string, depth = 0): Promise<string[]> {
    const cached = parents.get(name);
    if (cached) return cached;
    const base = "/sys/class/block/" + name;
    const slaves = await readdir(base + "/slaves").catch(() => [] as string[]);
    let disks: string[];
    if (slaves.length && depth < 8)
      disks = [...new Set((await Promise.all(slaves.map((s) => disksOf(s, depth + 1)))).flat())];
    else if (await lstat(base + "/partition").catch(() => undefined))
      disks = [posix.basename(posix.dirname(await realpath(base)))];
    else disks = [name];
    parents.set(name, disks);
    return disks;
  }
  const volumes: BlockVolume[] = [];
  for (const name of names) {
    const base = "/sys/class/block/" + name;
    const majmin = (await readText(base + "/dev")).trim();
    if (!/^\d+:\d+$/.test(majmin)) continue;
    const data = (await readText("/run/udev/data/b" + majmin)).split("\n");
    const disks = await disksOf(name).catch(() => [name]);
    const disk = disks[0] ?? name;
    const usage = udevValue(data, "ID_FS_USAGE");
    volumes.push({
      name,
      majmin,
      disks,
      fs: usage === "filesystem" ? udevValue(data, "ID_FS_TYPE") : undefined,
      uuid: usage === "filesystem" ? udevValue(data, "ID_FS_UUID") : undefined,
      label: udevValue(data, "ID_FS_LABEL"),
      model:
        udevValue(data, "ID_MODEL")?.replace(/_/g, " ") ||
        (await readText("/sys/block/" + disk + "/device/model")).trim() ||
        undefined,
      bus: udevValue(data, "ID_BUS"),
      size: Number((await readText(base + "/size")).trim()) * 512 || 0,
    });
  }
  return volumes;
}

export async function discoverImportVolumes() {
  const [volumes, table, swaps, storageUuid] = await Promise.all([
    readBlockVolumes(),
    readText("/proc/self/mountinfo"),
    readText("/proc/swaps"),
    readText("/etc/private-server/storage.uuid"),
  ]);
  return classifyVolumes(volumes, parseMountInfo(table), {
    swaps: swaps
      .split("\n")
      .slice(1)
      .map((l) => l.split(/\s+/)[0] ?? "")
      .filter((p) => p.startsWith("/dev/"))
      .map((p) => posix.basename(p)),
    storageUuid: storageUuid.trim() || undefined,
  });
}

/**
 * Adds the imports folder to the service named by the project. rslave lets disks
 * mounted later appear inside the running container without a restart.
 */
export async function attachLocalImports(
  model: { services: Record<string, unknown> },
  request: { service: string; target: string; key: string } | undefined,
) {
  if (!request || !Object.hasOwn(model.services, request.service)) return false;
  const root = await lstat(importsRoot).catch(() => undefined);
  if (!root?.isDirectory() || root.isSymbolicLink() || root.uid !== 0) return false;
  const service = z.record(z.string(), z.unknown()).parse(model.services[request.service]);
  const volumes = z.array(z.unknown()).parse(service.volumes ?? []);
  volumes.push({
    type: "bind",
    source: importsRoot,
    target: request.target,
    read_only: true,
    bind: { propagation: "rslave", create_host_path: false },
  });
  service.volumes = volumes;
  const environment = z.record(z.string(), z.unknown()).parse(service.environment ?? {});
  environment[request.key] = request.target;
  service.environment = environment;
  return true;
}

/** Formats that the Photos importer accepts from a mounted disk, and its per-file limit. */
export const photosMedia = /\.(?:jpe?g|png|mp4)$/i;
export const photosEntryLimit = 2 * 1024 ** 3;

/**
 * Formats of the Documents local import. TXT and CSV stop at a fixed 8 MiB in Documents; the
 * general limit is DOCUMENT_MAX_BYTES (256 MiB by default), configurable in the app, so larger
 * files are only flagged. ZIP files are import sources only at the first level of the disk.
 */
export const documentsMedia = /\.(?:pdf|jpe?g|png|docx|xlsx|pptx|odt|ods|odp|txt|csv)$/i;
export const documentsTextLimit = 8 * 1024 ** 2;
export const documentsDefaultLimit = 256 * 1024 ** 2;

export type ImportTarget = "photos" | "documents";
export type ImportProfile = {
  pattern: RegExp;
  /** Limit enforced by the application whatever its configuration. */
  entryLimit: number;
  video: RegExp;
  fixedLimits?: { pattern: RegExp; bytes: number }[];
  /** Default of a limit the application lets its administrator change. */
  configurableLimit?: number;
  /** Archives that the application opens itself when they sit at the top of the disk. */
  archive?: RegExp;
};
/** What each application ingests through its own official local import. */
export const importProfiles: Record<ImportTarget, ImportProfile> = {
  photos: { pattern: photosMedia, entryLimit: photosEntryLimit, video: /\.mp4$/i },
  documents: {
    pattern: documentsMedia,
    entryLimit: Number.POSITIVE_INFINITY,
    video: /^$/,
    fixedLimits: [{ pattern: /\.(?:txt|csv)$/i, bytes: documentsTextLimit }],
    configurableLimit: documentsDefaultLimit,
    archive: /\.zip$/i,
  },
};

/** How the destination treats one file: accepted, archive source, rejected or only flagged. */
export function classifyEntry(profile: ImportProfile, name: string, bytes: number, topLevel: boolean) {
  if (profile.archive?.test(name)) return topLevel ? "archive" : "unsupported";
  if (!profile.pattern.test(name)) return "unsupported";
  const limit =
    profile.fixedLimits?.find((item) => item.pattern.test(name))?.bytes ?? profile.entryLimit;
  if (bytes > limit) return "oversized";
  if (profile.configurableLimit !== undefined && bytes > profile.configurableLimit) return "large";
  return "accepted";
}
export const importTarget = z.enum(["photos", "documents"]);

/** Path inside a mounted disk: relative, without empty, "." or ".." parts. */
export const diskPath = z
  .string()
  .max(1024)
  .refine(
    (value) =>
      value === "" ||
      (!value.startsWith("/") &&
        !value.includes("\0") &&
        value.split("/").every((part) => part && part !== "." && part !== "..")),
  );

const hidden = (name: string) => name.startsWith(".") || name === "System Volume Information";

/** Resolves a relative path inside the disk, refusing links and other file systems. */
export async function resolveInside(root: string, relative: string) {
  const top = await lstat(root);
  if (!top.isDirectory() || top.isSymbolicLink()) throw Error("El disco no está montado.");
  let current = root;
  let info = top;
  for (const part of relative ? relative.split("/") : []) {
    current = posix.join(current, part);
    info = await lstat(current);
    if (info.isSymbolicLink() || info.dev !== top.dev || hidden(part)) throw Error("Ruta no permitida.");
  }
  return { path: current, info, device: top.dev };
}

export type BrowseEntry = {
  name: string;
  kind: "folder" | "file";
  bytes?: number;
  supported?: boolean;
  note?: string;
};

/** One folder level of a mounted disk, read-only and bounded. */
export async function browseVolume(
  root: string,
  relative: string,
  profile: ImportProfile | undefined,
  limit = 500,
) {
  const { path, info, device } = await resolveInside(root, relative);
  if (!info.isDirectory()) throw Error("No es una carpeta.");
  const entries: BrowseEntry[] = [];
  let truncated = false;
  for await (const item of await opendir(path)) {
    if (hidden(item.name)) continue;
    if (entries.length >= limit) {
      truncated = true;
      break;
    }
    const child = await lstat(posix.join(path, item.name)).catch(() => undefined);
    if (!child || child.isSymbolicLink() || child.dev !== device) continue;
    if (child.isDirectory()) entries.push({ name: item.name, kind: "folder" });
    else if (child.isFile()) {
      const kind = profile
        ? classifyEntry(profile, item.name, child.size, relative === "")
        : "unsupported";
      entries.push({
        name: item.name,
        kind: "file",
        bytes: child.size,
        supported: kind === "accepted" || kind === "archive" || kind === "large",
        ...(kind === "archive" ? { note: "ZIP: se importa su contenido" } : {}),
        ...(kind === "large" ? { note: "Supera el límite habitual" } : {}),
      });
    }
  }
  entries.sort((a, b) =>
    a.kind === b.kind ? a.name.localeCompare(b.name, "es") : a.kind === "folder" ? -1 : 1,
  );
  return { path: relative, entries, truncated };
}

/**
 * Files currently open on a device by any process, whatever its mount namespace (Photos reads
 * the disk from its container). Returns null when the process table cannot be read.
 */
export async function openFilesOn(device: number, proc = "/proc", budget = 50_000) {
  let readable = 0;
  let count = 0;
  for (const pid of await readdir(proc).catch(() => [] as string[])) {
    if (!/^\d+$/.test(pid)) continue;
    const folder = posix.join(proc, pid, "fd");
    const handles = await readdir(folder).catch(() => undefined);
    if (!handles) continue;
    readable++;
    for (const handle of handles) {
      if (--budget < 0) return null;
      const info = await stat(posix.join(folder, handle)).catch(() => undefined);
      if (info?.dev === device) count++;
    }
  }
  return readable > 1 ? count : null;
}

export type FolderSummary = { name: string; files: number; media: number; bytes: number };
export type VolumeInspection = {
  total: number;
  free: number;
  folders: FolderSummary[];
  media: { photos: number; videos: number; bytes: number };
  oversized: number;
  unsupported: number;
  skipped: number;
  complete: boolean;
  /** Files that the destination will reject, counted by extension. */
  rejected?: Record<string, number>;
  /** ZIP files the destination opens itself; their content is counted there. */
  archives?: number;
  /** Accepted files above a limit that the destination lets its administrator change. */
  large?: number;
  selection?: string[];
};

/**
 * Read-only, bounded walk of a mounted import disk. It never follows symbolic links
 * nor crosses into other file systems, and stops after a file count or time budget.
 * With a selection only those folders or files are counted.
 */
export async function inspectVolume(
  root: string,
  limits = { entries: 200_000, milliseconds: 60_000, folders: 64 },
  options: { paths?: string[]; profile?: ImportProfile } = {},
): Promise<VolumeInspection> {
  const top = await lstat(root);
  if (!top.isDirectory() || top.isSymbolicLink()) throw Error("El disco no está montado.");
  const profile = options.profile ?? importProfiles.photos;
  const space = await statfs(root);
  const result: VolumeInspection = {
    total: space.blocks * space.bsize,
    free: space.bavail * space.bsize,
    folders: [],
    media: { photos: 0, videos: 0, bytes: 0 },
    oversized: 0,
    unsupported: 0,
    skipped: 0,
    complete: true,
    rejected: {},
    selection: options.paths,
  };
  const reject = (name: string) => {
    const extension = /\.([\w-]{1,12})$/.exec(name)?.[1]?.toLowerCase() ?? "sin extensión";
    const rejected = result.rejected ?? {};
    if (rejected[extension] !== undefined || Object.keys(rejected).length < 40)
      rejected[extension] = (rejected[extension] ?? 0) + 1;
  };
  const deadline = Date.now() + limits.milliseconds;
  let budget = limits.entries;
  const rootFiles: FolderSummary = { name: ".", files: 0, media: 0, bytes: 0 };
  const count = async (path: string, name: string, folder: FolderSummary, topLevel: boolean) => {
    folder.files++;
    const info = await lstat(path).catch(() => undefined);
    if (!info) return void result.skipped++;
    const kind = classifyEntry(profile, name, info.size, topLevel);
    if (kind === "unsupported") {
      reject(name);
      return void result.unsupported++;
    }
    if (kind === "oversized") return void result.oversized++;
    folder.media++;
    folder.bytes += info.size;
    result.media.bytes += info.size;
    if (kind === "archive") result.archives = (result.archives ?? 0) + 1;
    else if (profile.video.test(name)) result.media.videos++;
    else result.media.photos++;
    if (kind === "large") result.large = (result.large ?? 0) + 1;
  };
  const walk = async (directory: string, depth: number, folder?: FolderSummary) => {
    let handle: Awaited<ReturnType<typeof opendir>>;
    try {
      handle = await opendir(directory);
    } catch {
      return void result.skipped++;
    }
    for await (const item of handle) {
      if (--budget < 0 || Date.now() > deadline) {
        result.complete = false;
        return;
      }
      if (item.name.startsWith(".") || item.name === "System Volume Information") continue;
      const path = posix.join(directory, item.name);
      if (item.isDirectory()) {
        const info = await lstat(path).catch(() => undefined);
        if (!info || info.dev !== top.dev || depth > 32) {
          result.skipped++;
          continue;
        }
        const target = folder ?? { name: item.name, files: 0, media: 0, bytes: 0 };
        if (!folder && result.folders.length < limits.folders) result.folders.push(target);
        await walk(path, depth + 1, target);
        if (!result.complete) return;
      } else if (item.isFile())
        await count(path, item.name, folder ?? rootFiles, depth === 0 && !folder);
    }
  };
  if (options.paths?.length) {
    for (const relative of options.paths) {
      const found = await resolveInside(root, relative).catch(() => undefined);
      if (!found) {
        result.skipped++;
        continue;
      }
      const name = relative.split("/").pop() ?? relative;
      const target = { name: relative, files: 0, media: 0, bytes: 0 };
      if (result.folders.length < limits.folders) result.folders.push(target);
      if (found.info.isDirectory()) await walk(found.path, 0, target);
      else if (found.info.isFile()) await count(found.path, name, target, !relative.includes("/"));
      if (!result.complete) break;
    }
  } else await walk(root, 0);
  result.folders.sort((a, b) => a.name.localeCompare(b.name));
  if (rootFiles.files) result.folders.unshift(rootFiles);
  return result;
}
