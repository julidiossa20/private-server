import { constants } from "node:fs";
import { type FileHandle, lstat, open, opendir, readFile, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { protectedPath } from "./disk-center.js";

const fdBase = (file: FileHandle) => "/proc/self/fd/" + file.fd + "/.";

/**
 * Why a trash entry cannot be removed as a regular item.
 * - reserved: database, configuration or secret names, inside the entry or in its origin.
 * - in-use: linked to a deployment or mounted by a container.
 * - permissions: a folder owned by an application user or writable by others.
 * - special: symbolic link, device, socket or file with several hard links.
 * - mount: the disk or its mount changed or could not be confirmed.
 * - changed: the entry changed during the operation.
 * - unverifiable: the entry could not be read safely.
 */
export type TrashBlockReason =
  | "reserved"
  | "in-use"
  | "permissions"
  | "special"
  | "mount"
  | "changed"
  | "unverifiable";

export class TrashBlock extends Error {
  constructor(
    readonly reason: TrashBlockReason,
    readonly id?: string,
  ) {
    super(reason);
  }
}

export const blockReason = (error: unknown): TrashBlockReason =>
  error instanceof TrashBlock ? error.reason : "unverifiable";

export async function mountId(file: FileHandle) {
  const id = /^mnt_id:\s+(\d+)$/m.exec(await readFile("/proc/self/fdinfo/" + file.fd, "utf8"))?.[1];
  if (!id) throw new TrashBlock("mount");
  return id;
}

async function openEntry(parent: FileHandle, key: string, expected: string, depth: number) {
  if (depth > 64 || key === ".." || key === "." || key.includes("/"))
    throw new TrashBlock("unverifiable");
  if (protectedPath(key)) throw new TrashBlock("reserved");
  const location = join(fdBase(parent), key);
  const stat = await lstat(location);
  if (
    !(stat.isFile() || stat.isDirectory()) ||
    stat.isSymbolicLink() ||
    (stat.isFile() && stat.nlink !== 1)
  )
    throw new TrashBlock("special");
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
      throw new TrashBlock("mount");
    return { item, info, location };
  } catch (error) {
    await item.close();
    throw error;
  }
}

export async function walkTrashEntry(
  parent: FileHandle,
  key: string,
  expected: string,
  depth = 0,
  onRemove?: () => Promise<void>,
): Promise<number> {
  const { item, info, location } = await openEntry(parent, key, expected, depth);
  try {
    let bytes = info.blocks * 512;
    if (info.isDirectory()) {
      if (info.uid !== 0 || info.mode & 0o022) throw new TrashBlock("permissions");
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
        throw new TrashBlock("changed");
      if (info.isDirectory()) await rmdir(location);
      else await unlink(location);
    }
    return bytes;
  } finally {
    await item.close();
  }
}

/**
 * Gives root ownership to the folders of an entry that is already in the trash, so the
 * regular purge checks apply. With `apply` false it only confirms that the whole tree can
 * be claimed (no links, special files or reserved names). Files keep their owner and mode.
 */
export async function claimTrashEntry(
  parent: FileHandle,
  key: string,
  expected: string,
  apply: boolean,
  depth = 0,
): Promise<number> {
  const { item, info } = await openEntry(parent, key, expected, depth);
  try {
    if (!info.isDirectory()) return 0;
    let changed = 0;
    if (apply && (info.uid !== 0 || info.mode & 0o022)) {
      if (info.uid !== 0 || info.gid !== 0) await item.chown(0, 0);
      if (info.mode & 0o022) await item.chmod(info.mode & 0o755);
      const after = await item.stat();
      if (after.ino !== info.ino || after.uid !== 0 || after.mode & 0o022)
        throw new TrashBlock("changed");
      changed++;
    }
    for await (const entry of await opendir(fdBase(item))) {
      changed += await claimTrashEntry(item, entry.name, expected, apply, depth + 1);
    }
    return changed;
  } finally {
    await item.close();
  }
}
