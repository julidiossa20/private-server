import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { diskQuery, protectedPath } from "./disk-center.js";
import { inspectExternalStorage } from "./storage.js";
import {
  blockReason,
  emptyContents,
  MeasureLimit,
  mountId,
  sweepTrashEntry,
  TrashBlock,
  type TrashBlockReason,
  type TrashContents,
  trashVerdict,
} from "./trash-tree.js";

const location = diskQuery.shape.segments.removeDefault().min(1);
export const trashRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status"), uuid: z.string().uuid() }),
  z.strictObject({
    action: z.literal("purge"),
    uuid: z.string().uuid(),
    ids: z
      .array(z.string().uuid())
      .min(1)
      .max(500)
      .refine((keys) => new Set(keys).size === keys.length),
    confirm: z.literal("ELIMINAR"),
    /** Also removes entries that hold application data once nothing uses them. */
    force: z.boolean().default(false),
  }),
  z.strictObject({ action: z.literal("list"), uuid: z.string().uuid() }),
  z.strictObject({ action: z.literal("measure"), uuid: z.string().uuid(), id: z.string().uuid() }),
  z.strictObject({ action: z.literal("dismiss"), uuid: z.string().uuid() }),
  z.strictObject({
    action: z.literal("trash"),
    uuid: z.string().uuid(),
    segments: location,
    confirm: z.string().min(1),
  }),
  z.strictObject({ action: z.literal("restore"), uuid: z.string().uuid(), id: z.string().uuid() }),
]);
const receipt = z.object({ uuid: z.string().uuid(), segments: location, at: z.string() });
export type TrashListEntry = z.infer<typeof receipt> & {
  id: string;
  bytes?: number;
  /** What it holds; missing when it could not be measured in time. */
  contents?: TrashContents;
  locked: boolean;
  /** Can be removed with the reinforced confirmation because nothing uses it. */
  forcible: boolean;
  reason?: TrashBlockReason;
  /** Receipt left by an interrupted purge; its content is already gone. */
  residue?: boolean;
};
export type TrashProgress = {
  stage: "measuring" | "removing";
  /** Entries removed. */
  done: number;
  files: number;
  totalFiles: number;
  bytes: number;
  totalBytes: number;
};
// Sizes already measured, reused while the entry keeps the same inode and times.
const measured = new Map<string, { stamp: string; contents: TrashContents }>();
export const blockMessages: Record<TrashBlockReason, string> = {
  reserved: "Contiene una base de datos, configuración o secreto de una aplicación.",
  "in-use":
    "Lo usa un despliegue o un contenedor. Si el proyecto está en la papelera de despliegues, elimínalo allí primero.",
  permissions: "Pertenece a una aplicación o permite escritura a otros usuarios.",
  special: "Contiene enlaces o archivos especiales.",
  mount: "El disco cambió o no se pudo confirmar el montaje.",
  changed: "El contenido cambió durante la operación.",
  unverifiable: "No se pudo verificar el contenido.",
};
export async function trashOp(
  input: z.infer<typeof trashRequest>,
  inUse: (path: string) => Promise<boolean>,
  progress?: (status: TrashProgress) => Promise<void>,
) {
  const disk = await inspectExternalStorage();
  if (!disk.uuid || disk.uuid !== input.uuid || !disk.path || disk.state !== "operativo")
    throw new TrashBlock("mount");
  const flags = constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const root = await open(disk.path, flags);
  const handles = [root];
  const base = (n: number) => "/proc/self/fd/" + n + "/.";
  try {
    const metadata = await root.stat();
    if (metadata.uid !== 0 || metadata.mode & 0o022) throw new TrashBlock("permissions");
    const mount = await mountId(root);
    const device = metadata.dev;
    if (device === (await lstat("/")).dev) throw new TrashBlock("mount");
    async function child(parent: number, key: string) {
      const h = await open(join(base(parent), key), flags);
      handles.push(h);
      const info = await h.stat();
      if ((await mountId(h)) !== mount || info.dev !== device || info.uid !== 0 || info.mode & 0o022)
        throw Error();
      return h.fd;
    }
    const box = join(base(root.fd), ".panel-trash");
    if (input.action === "trash")
      await mkdir(box, { mode: 0o700 }).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
    if (input.action === "list" && !(await lstat(box).catch(() => undefined))) return [];
    const bin = await child(root.fd, ".panel-trash");
    const lookup = async (id: string) => {
      const record = await open(
        join(base(bin), id, "record"),
        constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await record.stat();
        if (
          stat.dev !== device ||
          !stat.isFile() ||
          stat.uid !== 0 ||
          stat.mode & 0o077 ||
          stat.size > 8192 ||
          stat.nlink !== 1 ||
          (await mountId(record)) !== mount
        )
          throw Error();
        return receipt.parse(JSON.parse(await record.readFile("utf8")));
      } finally {
        await record.close();
      }
    };

    async function removeReceipt(fd: number, id: string) {
      const slot = base(fd);
      const remaining = await readdir(slot);
      if (remaining.length !== 1 || remaining[0] !== "record") throw Error();
      const info = await lookup(id);
      if (info.uuid !== input.uuid) throw Error();
      const before = await lstat(slot);
      const current = await lstat(join(base(bin), id));
      if (
        before.dev !== device ||
        before.ino !== current.ino ||
        current.dev !== device ||
        !current.isDirectory()
      )
        throw Error();
      await unlink(join(slot, "record"));
      await rmdir(join(base(bin), id));
      await handles.find((h) => h.fd === bin)?.sync();
    }
    if (input.action === "status" || input.action === "dismiss") throw Error();
    const rootPath = disk.path;
    const openSlot = async (key: string) => {
      const fd = await child(bin, key);
      const slot = handles.at(-1);
      if (!slot || slot.fd !== fd) throw new TrashBlock("unverifiable", key);
      return slot;
    };
    const closeSlot = async (slot: FileHandle) => {
      handles.splice(handles.indexOf(slot), 1);
      await slot.close();
    };
    const used = async (key: string, r: z.infer<typeof receipt>) =>
      (await inUse(join(rootPath, ...r.segments))) ||
      (await inUse(join(rootPath, ".panel-trash", key, "entry")));
    const stamp = (info: Stats) => [info.ino, info.mtimeMs, info.ctimeMs].join(":");
    const inside = (slot: FileHandle) =>
      lstat(join(base(slot.fd), "entry")).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
    async function survey(slot: FileHandle, key: string, deadline?: number) {
      const r = await lookup(key);
      if (r.uuid !== input.uuid) throw new TrashBlock("unverifiable", key);
      const info = await inside(slot);
      if (!info && (await readdir(base(slot.fd))).join() !== "record")
        throw new TrashBlock("unverifiable", key);
      const cacheKey = input.uuid + "/" + key;
      let contents: TrashContents | undefined;
      let failure: TrashBlockReason | undefined;
      if (info) {
        const cached = measured.get(cacheKey);
        if (cached && cached.stamp === stamp(info) && deadline) contents = cached.contents;
        else
          try {
            const fresh = emptyContents();
            await sweepTrashEntry(slot, "entry", { device, mount, contents: fresh, deadline });
            contents = fresh;
            measured.set(cacheKey, { stamp: stamp(info), contents });
          } catch (error) {
            if (!(error instanceof MeasureLimit)) failure = blockReason(error);
            else if (!deadline) throw error;
          }
      }
      const verdict = trashVerdict({
        contents,
        failure,
        originReserved: r.segments.some(protectedPath),
        inUse: await used(key, r),
      });
      const entry: TrashListEntry = {
        id: key,
        ...r,
        bytes: info ? contents?.bytes : 0,
        contents,
        ...verdict,
        ...(info ? {} : { residue: true, locked: verdict.reason === "in-use" }),
      };
      return entry;
    }
    if (input.action === "measure") {
      const slot = await openSlot(input.id);
      try {
        const entry = await survey(slot, input.id, Date.now() + 20_000);
        if (!entry.contents && !entry.residue && !entry.reason) throw new MeasureLimit();
        return entry;
      } finally {
        await closeSlot(slot);
      }
    }
    if (input.action === "purge") {
      if (!progress) throw Error();
      const validate = async () => {
        const current = await inspectExternalStorage();
        const point = await lstat(rootPath);
        if (
          current.uuid !== input.uuid ||
          current.path !== rootPath ||
          current.state !== "operativo" ||
          point.dev !== device ||
          point.ino !== metadata.ino ||
          !point.isDirectory()
        )
          throw new TrashBlock("mount");
      };
      const status: TrashProgress = {
        stage: "measuring",
        done: 0,
        files: 0,
        totalFiles: 0,
        bytes: 0,
        totalBytes: 0,
      };
      // Measure and check every selected entry before removing the first one.
      for (const key of input.ids) {
        const slot = await openSlot(key);
        try {
          const entry = await survey(slot, key);
          if (entry.locked && !(input.force && entry.forcible))
            throw new TrashBlock(entry.reason ?? "unverifiable", key);
          status.totalFiles += entry.contents?.files ?? 0;
          status.totalBytes += entry.contents?.bytes ?? 0;
        } catch (error) {
          throw error instanceof TrashBlock && error.id
            ? error
            : new TrashBlock(blockReason(error), key);
        } finally {
          await closeSlot(slot);
        }
        await progress({ ...status });
      }
      status.stage = "removing";
      await validate();
      await progress({ ...status });
      let lastCheck = Date.now();
      const beforeRemoval = async (bytes: number) => {
        if (Date.now() - lastCheck >= 1500) {
          await validate();
          await progress({ ...status });
          lastCheck = Date.now();
        }
        status.files++;
        status.bytes += bytes;
      };
      for (const key of input.ids) {
        const slot = await openSlot(key);
        try {
          const r = await lookup(key);
          if (r.uuid !== input.uuid) throw new TrashBlock("unverifiable");
          if (await used(key, r)) throw new TrashBlock("in-use");
          if (await inside(slot))
            await sweepTrashEntry(slot, "entry", {
              device,
              mount,
              contents: emptyContents(),
              beforeRemoval,
            });
          else if ((await readdir(base(slot.fd))).join() !== "record")
            throw new TrashBlock("unverifiable");
          await slot.sync();
          await removeReceipt(slot.fd, key);
          measured.delete(input.uuid + "/" + key);
          status.done++;
          await progress({ ...status });
        } catch (error) {
          throw error instanceof TrashBlock && error.id
            ? error
            : new TrashBlock(blockReason(error), key);
        } finally {
          await closeSlot(slot);
        }
      }
      // An empty box leaves nothing behind on the disk.
      if (!(await readdir(base(bin))).length)
        await rmdir(join(base(root.fd), ".panel-trash")).catch(() => undefined);
      return status;
    }
    if (input.action === "list") {
      const list: TrashListEntry[] = [];
      const budget = Date.now() + 8_000;
      for (const key of (await readdir(base(bin))).filter(
        (k) => z.string().uuid().safeParse(k).success,
      )) {
        if (!(await lstat(join(base(bin), key))).isDirectory()) continue;
        let slot: FileHandle | undefined;
        try {
          slot = await openSlot(key);
          list.push(await survey(slot, key, budget));
        } catch {
          // Entries from another disk or without a valid receipt are not shown.
        } finally {
          if (slot) await closeSlot(slot);
        }
      }
      return list;
    }
    const id = input.action === "restore" ? input.id : randomUUID();
    if (input.action === "trash") await mkdir(join(base(bin), id), { mode: 0o700 });
    const slot = await child(bin, id);
    const info =
      input.action === "restore"
        ? await lookup(id)
        : { uuid: input.uuid, segments: input.segments, at: new Date().toISOString() };
    const parts = info.segments;
    const name = parts.at(-1);
    if (
      !name ||
      info.uuid !== disk.uuid ||
      parts.some(protectedPath) ||
      (input.action === "trash" && input.confirm !== name)
    )
      throw Error();
    let parent = root.fd;
    for (const part of parts.slice(0, -1)) parent = await child(parent, part);
    const live = join(base(parent), name);
    const archived = join(base(slot), "entry");
    const restore = input.action === "restore";
    const from = restore ? archived : live;
    const to = restore ? live : archived;
    const entry = await lstat(from);
    if (
      entry.dev !== device ||
      (!entry.isDirectory() && !entry.isFile()) ||
      entry.isSymbolicLink() ||
      (entry.isFile() && entry.nlink !== 1)
    )
      throw Error();
    if (parts.length === 1 && entry.isDirectory()) throw Error();
    if (await inUse(join(disk.path, ...parts))) throw Error();
    if ((await inspectExternalStorage()).uuid !== input.uuid) throw Error();
    await lstat(to)
      .then(() => {
        throw Error();
      })
      .catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
    if (!restore)
      await writeFile(join(base(slot), "record"), JSON.stringify(info), { flag: "wx", mode: 0o600 });
    await rename(from, to);
    if (restore) await removeReceipt(slot, id);
    return { id };
  } finally {
    await Promise.all(handles.map((h) => h.close()));
  }
}
