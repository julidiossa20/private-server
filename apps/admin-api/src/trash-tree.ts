import { constants } from "node:fs";
import { type FileHandle, lstat, open, opendir, readFile, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { protectedPath } from "./disk-center.js";

const fdBase = (file: FileHandle) => "/proc/self/fd/" + file.fd + "/.";

export async function mountId(file: FileHandle) {
  const id = /^mnt_id:\s+(\d+)$/m.exec(await readFile("/proc/self/fdinfo/" + file.fd, "utf8"))?.[1];
  if (!id) throw Error("No se pudo confirmar el montaje.");
  return id;
}

export async function walkTrashEntry(
  parent: FileHandle,
  key: string,
  expected: string,
  depth = 0,
  onRemove?: () => Promise<void>,
): Promise<number> {
  if (depth > 64 || key === ".." || key === "." || key.includes("/") || protectedPath(key))
    throw Error("Elemento protegido.");
  const location = join(fdBase(parent), key);
  const stat = await lstat(location);
  if (
    !(stat.isFile() || stat.isDirectory()) ||
    stat.isSymbolicLink() ||
    (stat.isFile() && stat.nlink !== 1)
  )
    throw Error("Enlace o archivo especial.");
  const item = await open(
    location,
    constants.O_RDONLY |
      constants.O_NONBLOCK |
      constants.O_NOFOLLOW |
      (stat.isDirectory() ? constants.O_DIRECTORY : 0),
  );
  try {
    const info = await item.stat();
    if (info.ino !== stat.ino || info.dev !== stat.dev || (await mountId(item)) !== expected)
      throw Error("El montaje cambió.");
    let bytes = info.blocks * 512;
    if (info.isDirectory()) {
      if (info.uid !== 0 || info.mode & 0o022) throw Error("Directorio sin protección.");
      for await (const entry of await opendir(fdBase(item))) {
        bytes += await walkTrashEntry(item, entry.name, expected, depth + 1, onRemove);
      }
    }
    if (onRemove) {
      await onRemove();
      const last = await lstat(location);
      if (
        last.dev !== info.dev ||
        last.ino !== info.ino ||
        (await mountId(item)) !== expected ||
        (info.isFile() && last.nlink !== 1)
      )
        throw Error("La entrada ha cambiado.");
      if (info.isDirectory()) await rmdir(location);
      else await unlink(location);
    }
    return bytes;
  } finally {
    await item.close();
  }
}
