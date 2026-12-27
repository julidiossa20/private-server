import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { diskQuery, protectedPath } from "./disk-center.js";
import { inspectExternalStorage } from "./storage.js";

const location = diskQuery.shape.segments.removeDefault().min(1);
export const trashRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), uuid: z.string().uuid() }),
  z.strictObject({
    action: z.literal("trash"),
    uuid: z.string().uuid(),
    segments: location,
    confirm: z.string().min(1),
  }),
  z.strictObject({ action: z.literal("restore"), uuid: z.string().uuid(), id: z.string().uuid() }),
]);
const receipt = z.object({ uuid: z.string().uuid(), segments: location, at: z.string() });
export async function trashOp(
  input: z.infer<typeof trashRequest>,
  inUse: (path: string) => Promise<boolean>,
) {
  const disk = await inspectExternalStorage();
  if (!disk.uuid || disk.uuid !== input.uuid || !disk.path || disk.state !== "operativo") throw Error();
  const flags = constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const root = await open(disk.path, flags);
  const handles = [root];
  const base = (n: number) => "/proc/self/fd/" + n + "/.";
  try {
    const device = (await root.stat()).dev;
    if (device === (await lstat("/")).dev) throw Error();
    async function child(parent: number, key: string) {
      const h = await open(join(base(parent), key), flags);
      handles.push(h);
      const info = await h.stat();
      if (info.dev !== device || info.uid !== 0 || info.mode & 0o022) throw Error();
      return h.fd;
    }
    const box = join(base(root.fd), ".panel-trash");
    if (input.action === "trash")
      await mkdir(box, { mode: 0o700 }).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
    if (input.action === "list" && !(await lstat(box).catch(() => undefined))) return [];
    const bin = await child(root.fd, ".panel-trash");
    const lookup = async (id: string) =>
      receipt.parse(JSON.parse(await readFile(join(base(bin), id, "record"), "utf8")));
    if (input.action === "list") {
      const list = [];
      for (const key of (await readdir(base(bin))).filter(
        (k) => z.string().uuid().safeParse(k).success,
      )) {
        if (
          (await lstat(join(base(bin), key))).isDirectory() &&
          (await lstat(join(base(bin), key, "entry")).catch(() => false))
        ) {
          const r = await lookup(key);
          if (r.uuid === disk.uuid) list.push({ id: key, ...r });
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
    return { id };
  } finally {
    await Promise.all(handles.map((h) => h.close()));
  }
}
