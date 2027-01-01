import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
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
  claimTrashEntry,
  mountId,
  TrashBlock,
  type TrashBlockReason,
  walkTrashEntry,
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
  }),
  z.strictObject({ action: z.literal("list"), uuid: z.string().uuid() }),
  z.strictObject({
    action: z.literal("trash"),
    uuid: z.string().uuid(),
    segments: location,
    confirm: z.string().min(1),
  }),
  z.strictObject({ action: z.literal("restore"), uuid: z.string().uuid(), id: z.string().uuid() }),
  z.strictObject({
    action: z.literal("claim"),
    uuid: z.string().uuid(),
    id: z.string().uuid(),
    confirm: z.literal("ASEGURAR"),
  }),
]);
const receipt = z.object({ uuid: z.string().uuid(), segments: location, at: z.string() });
export type TrashListEntry = z.infer<typeof receipt> & {
  id: string;
  bytes?: number;
  locked: boolean;
  reason?: TrashBlockReason;
  /** Receipt left by an interrupted purge; its content is already gone. */
  residue?: boolean;
};
export const blockMessages: Record<TrashBlockReason, string> = {
  reserved: "Contiene una base de datos, configuración o secreto reservado.",
  "in-use": "Lo usa un despliegue o un contenedor.",
  permissions: "Pertenece a una aplicación o permite escritura a otros usuarios.",
  special: "Contiene enlaces o archivos especiales.",
  mount: "El disco cambió o no se pudo confirmar el montaje.",
  changed: "El contenido cambió durante la operación.",
  unverifiable: "No se pudo verificar el contenido.",
};
export async function trashOp(
  input: z.infer<typeof trashRequest>,
  inUse: (path: string) => Promise<boolean>,
  progress?: (done: number, files: number) => Promise<void>,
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
    if (input.action === "status") throw Error();
    if (input.action === "purge") {
      if (!progress) throw Error();
      const currentPath = disk.path;
      const validate = async () => {
        const current = await inspectExternalStorage();
        const point = await lstat(currentPath);
        if (
          current.uuid !== input.uuid ||
          current.path !== currentPath ||
          current.state !== "operativo" ||
          point.dev !== device ||
          point.ino !== metadata.ino ||
          !point.isDirectory()
        )
          throw new TrashBlock("mount");
      };
      let done = 0;
      let files = 0;
      let lastCheck = 0;
      const beforeRemoval = async () => {
        if (Date.now() - lastCheck >= 1500) {
          await validate();
          await progress(done, files);
          lastCheck = Date.now();
        }
        files++;
      };
      // Validate every selected entry before changing the first one.
      for (const remove of [false, true]) {
        for (const key of input.ids) {
          const fd = await child(bin, key);
          const slot = handles.at(-1);
          if (!slot || slot.fd !== fd) throw new TrashBlock("unverifiable", key);
          try {
            const r = await lookup(key);
            if (r.uuid !== input.uuid) throw new TrashBlock("unverifiable");
            if (r.segments.some(protectedPath)) throw new TrashBlock("reserved");
            if (
              (await inUse(join(currentPath, ...r.segments))) ||
              (await inUse(join(currentPath, ".panel-trash", key, "entry")))
            )
              throw new TrashBlock("in-use");
            await validate();
            const content = await lstat(join(base(fd), "entry")).catch((e) => {
              if (e.code !== "ENOENT") throw e;
            });
            if (content)
              await walkTrashEntry(slot, "entry", mount, 0, remove ? beforeRemoval : undefined);
            else if ((await readdir(base(fd))).join() !== "record")
              throw new TrashBlock("unverifiable");
            if (remove) {
              await slot.sync();
              await removeReceipt(fd, key);
              done++;
              await progress(done, files);
            }
          } catch (error) {
            throw error instanceof TrashBlock && error.id
              ? error
              : new TrashBlock(blockReason(error), key);
          } finally {
            await slot.close();
            handles.pop();
          }
        }
      }
      return { done, files };
    }
    if (input.action === "claim") {
      const fd = await child(bin, input.id);
      const slot = handles.at(-1);
      if (!slot || slot.fd !== fd) throw new TrashBlock("unverifiable");
      const r = await lookup(input.id);
      if (r.uuid !== input.uuid) throw new TrashBlock("unverifiable");
      if (r.segments.some(protectedPath)) throw new TrashBlock("reserved");
      if (
        (await inUse(join(disk.path, ...r.segments))) ||
        (await inUse(join(disk.path, ".panel-trash", input.id, "entry")))
      )
        throw new TrashBlock("in-use");
      // Dry pass first: nothing changes unless the whole tree can be claimed.
      await claimTrashEntry(slot, "entry", mount, false);
      if ((await inspectExternalStorage()).uuid !== input.uuid) throw new TrashBlock("mount");
      const changed = await claimTrashEntry(slot, "entry", mount, true);
      await slot.sync();
      return { id: input.id, changed };
    }
    if (input.action === "list") {
      const list: TrashListEntry[] = [];
      for (const key of (await readdir(base(bin))).filter(
        (k) => z.string().uuid().safeParse(k).success,
      )) {
        if (!(await lstat(join(base(bin), key))).isDirectory()) continue;
        const content = await lstat(join(base(bin), key, "entry")).catch(() => undefined);
        if (!content && (await readdir(join(base(bin), key))).join() !== "record") continue;
        const fd = await child(bin, key);
        const slot = handles.at(-1);
        if (!slot || slot.fd !== fd) throw Error();
        try {
          const r = await lookup(key);
          if (r.uuid !== disk.uuid) continue;
          if (!content) {
            list.push({ id: key, ...r, bytes: 0, locked: false, residue: true });
            continue;
          }
          let bytes: number | undefined;
          let reason: TrashBlockReason | undefined;
          try {
            bytes = await walkTrashEntry(slot, "entry", mount);
          } catch (error) {
            reason = blockReason(error);
          }
          if (r.segments.some(protectedPath)) reason = "reserved";
          else if (
            (await inUse(join(disk.path, ...r.segments))) ||
            (await inUse(join(disk.path, ".panel-trash", key, "entry")))
          )
            reason = "in-use";
          list.push({ id: key, ...r, bytes, locked: Boolean(reason), reason });
        } finally {
          await slot.close();
          handles.pop();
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
