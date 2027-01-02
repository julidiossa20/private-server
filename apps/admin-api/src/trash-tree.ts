import { constants } from "node:fs";
import { type FileHandle, lstat, open, readdir, readFile, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { protectedPath } from "./disk-center.js";

const fdBase = (file: FileHandle) => "/proc/self/fd/" + file.fd + "/.";

/**
 * Why a trash entry cannot be removed as a regular item.
 * - reserved: database, configuration or secret names, inside the entry or in its origin.
 * - in-use: linked to a deployment (active or retired) or mounted by a container.
 * - permissions: owned by an application user or writable by others.
 * - special: symbolic link, device, socket or file with several hard links.
 * - mount: the disk or its mount changed, or the entry crosses into another mount.
 * - changed: the entry changed during the operation.
 * - unverifiable: the entry could not be read safely.
 */
export type TrashBlockReason =
  "reserved" | "in-use" | "permissions" | "special" | "mount" | "changed" | "unverifiable";

export class TrashBlock extends Error {
  constructor(
    readonly reason: TrashBlockReason,
    readonly id?: string,
  ) {
    super(reason);
  }
}

/** The measurement ran out of its time budget; nothing is wrong with the entry. */
export class MeasureLimit extends Error {}

export const blockReason = (error: unknown): TrashBlockReason =>
  error instanceof TrashBlock ? error.reason : "unverifiable";

export async function mountId(file: FileHandle) {
  const id = /^mnt_id:\s+(\d+)$/m.exec(await readFile("/proc/self/fdinfo/" + file.fd, "utf8"))?.[1];
  if (!id) throw new TrashBlock("mount");
  return id;
}

/** What an entry holds, so the panel can explain it before a definitive removal. */
export type TrashContents = {
  bytes: number;
  files: number;
  /** Reserved names found inside (database, configuration, secrets), at most eight. */
  reserved: string[];
  /** Folder owners other than the administrator (PostgreSQL uses 70 or 999), at most eight. */
  owners: number[];
  /** Some folder can be written by other users. */
  shared: boolean;
  /** Symbolic links, sockets, devices, pipes and files with several hard links. */
  special: number;
};

export const emptyContents = (): TrashContents => ({
  bytes: 0,
  files: 0,
  reserved: [],
  owners: [],
  shared: false,
  special: 0,
});

type Sweep = {
  device: number;
  mount: string;
  contents: TrashContents;
  /** Epoch limit for a measurement; removal never has one. */
  deadline?: number;
  /** Called before each deletion; without it the sweep only measures. */
  beforeRemoval?: (bytes: number) => Promise<void>;
};

function note(contents: TrashContents, key: string, info: Awaited<ReturnType<typeof lstat>>) {
  contents.files++;
  contents.bytes += Number(info.blocks) * 512;
  if (protectedPath(key) && contents.reserved.length < 8 && !contents.reserved.includes(key))
    contents.reserved.push(key);
  // Folders decide who could still write inside; file owners alone never lock an entry.
  const uid = Number(info.uid);
  if (info.isDirectory()) {
    if (uid !== 0 && contents.owners.length < 8 && !contents.owners.includes(uid))
      contents.owners.push(uid);
    if (Number(info.mode) & 0o022) contents.shared = true;
  }
  if (!(info.isDirectory() || info.isFile()) || (info.isFile() && Number(info.nlink) !== 1))
    contents.special++;
}

/**
 * Walks an entry that is already inside the trash box without following symbolic links and
 * without leaving its mount. It records what the entry holds and, with `beforeRemoval`, deletes
 * it bottom-up: links, sockets and devices are unlinked (never opened), folders are opened by
 * descriptor and checked against the expected mount before their content is touched.
 * Ownership, reserved names and permissions never stop it; deciding whether that is allowed
 * is the caller's job (see `trashVerdict`).
 */
export async function sweepTrashEntry(
  parent: FileHandle,
  key: string,
  sweep: Sweep,
  depth = 0,
): Promise<void> {
  if (depth > 128 || !key || key === "." || key === ".." || key.includes("/") || key.includes("\0"))
    throw new TrashBlock("unverifiable");
  if (sweep.deadline && Date.now() > sweep.deadline) throw new MeasureLimit();
  const location = join(fdBase(parent), key);
  const info = await lstat(location);
  if (info.dev !== sweep.device) throw new TrashBlock("mount");
  note(sweep.contents, key, info);
  if (info.isDirectory()) {
    const item = await open(
      location,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const opened = await item.stat();
      if (
        opened.ino !== info.ino ||
        opened.dev !== sweep.device ||
        (await mountId(item)) !== sweep.mount
      )
        throw new TrashBlock("mount");
      for (const name of await readdir(fdBase(item)))
        await sweepTrashEntry(item, name, sweep, depth + 1);
    } finally {
      await item.close();
    }
  }
  if (!sweep.beforeRemoval) return;
  await sweep.beforeRemoval(Number(info.blocks) * 512);
  const last = await lstat(location);
  if (last.dev !== info.dev || last.ino !== info.ino) throw new TrashBlock("changed");
  if (info.isDirectory()) await rmdir(location);
  else await unlink(location);
}

/**
 * Decides how an entry may be removed. Content that only makes it sensitive (databases,
 * application owners, links) can be removed with the reinforced confirmation once nothing
 * uses it; an entry in use, a changed mount or an unreadable entry can never be forced.
 */
export function trashVerdict(input: {
  contents?: TrashContents;
  /** Error found while measuring; `undefined` with no contents means it was not measured. */
  failure?: TrashBlockReason;
  originReserved: boolean;
  inUse: boolean;
}): { reason?: TrashBlockReason; locked: boolean; forcible: boolean } {
  const { contents, failure } = input;
  let reason: TrashBlockReason | undefined = failure;
  if (!reason && contents) {
    if (contents.reserved.length) reason = "reserved";
    else if (contents.owners.length || contents.shared) reason = "permissions";
    else if (contents.special) reason = "special";
  }
  if (!reason && input.originReserved) reason = "reserved";
  if (input.inUse) reason = "in-use";
  const sensitive = reason === "reserved" || reason === "permissions" || reason === "special";
  const unmeasured = !contents && !failure;
  return {
    reason,
    locked: Boolean(reason) || unmeasured,
    forcible: !input.inUse && (sensitive || (unmeasured && !reason)),
  };
}
