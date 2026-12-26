import { access, chown, constants, lstat, mkdir, open, realpath } from "node:fs/promises";
import { posix } from "node:path";

import { inspectExternalStorage } from "../storage.js";
import type { DataPlan } from "./contracts.js";

const { join } = posix;
export const storageError =
  "Almacenamiento no disponible. El despliegue no se ha iniciado para proteger sus datos.";
export function volumeOptions(plan: DataPlan) {
  const root = plan.root;
  return plan.volumes.map((v) => ({
    type: "bind",
    source: join(root, "deployments", plan.folder, v.folder),
    target: v.target,
    bind: { create_host_path: false },
  }));
}
export async function checkWriteAccess() {
  const disk = await inspectExternalStorage();
  if (disk.state !== "operativo" || disk.path !== "/mnt/private-storage" || !disk.uuid)
    throw Error(storageError);
  const root = await open(disk.path, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const stat = await root.stat();
    if (stat.dev === (await lstat("/")).dev || stat.uid !== 0 || stat.mode & 0o022)
      throw Error(storageError);
    const base = join("/proc/self/fd", String(root.fd), "deployments");
    const parent = await lstat(base);
    if (!parent.isDirectory() || parent.dev !== stat.dev || parent.uid !== 0 || parent.mode & 0o022)
      throw Error(storageError);
    const probe = await open(
      join(base, ".write-check"),
      constants.O_NOFOLLOW | constants.O_CREAT | constants.O_RDWR | constants.O_NONBLOCK,
      0o600,
    );
    try {
      const identity = await probe.stat();
      if (
        !identity.isFile() ||
        identity.nlink !== 1 ||
        identity.uid !== 0 ||
        identity.dev !== stat.dev ||
        identity.size > 36
      )
        throw Error(storageError);
      if (identity.size !== 0 && (await probe.readFile("utf8")) !== disk.uuid) throw Error(storageError);
      await probe.write(disk.uuid, 0, "utf8");
      await probe.sync();
    } finally {
      await probe.close();
    }
    const current = await inspectExternalStorage();
    if (current.uuid !== disk.uuid || current.state !== "operativo") throw Error(storageError);
    return { state: current.state, uuid: disk.uuid, write: true };
  } finally {
    await root.close();
  }
}
export async function ensureData(plan: DataPlan, create = false) {
  const disk = await inspectExternalStorage();
  if (disk.state !== "operativo" || disk.uuid !== plan.uuid || disk.path !== plan.root)
    throw Error(storageError);
  const anchor = await open(plan.root, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const original = await anchor.stat();
    if (original.dev === (await lstat("/")).dev || original.uid !== 0 || original.mode & 0o022)
      throw Error(storageError);
    const parent = join("/proc/self/fd", String(anchor.fd), "deployments");
    const project = join(parent, plan.folder);
    const paths = [parent, project, ...plan.volumes.map((v) => join(project, v.folder))];
    const expected = original;

    for (const path of paths) {
      if (create) {
        if (path === parent)
          await mkdir(path, { mode: 0o700 }).catch((error) => {
            if (error.code !== "EEXIST") throw error;
          });
        else await mkdir(path, { mode: 0o700 });
      }
      const volume = plan.volumes.find((v) => path === join(project, v.folder));
      const owner =
        volume?.target === "/var/lib/postgresql"
          ? 70
          : volume?.target === "/var/lib/postgresql/data"
            ? 999
            : volume
              ? 101
              : 0;
      if (create && owner) await chown(path, owner, owner);
      const st = await lstat(path);
      if (
        !st.isDirectory() ||
        st.dev !== expected.dev ||
        (await realpath(path)) !== join(plan.root, "deployments", path.slice(parent.length + 1)) ||
        st.uid !== owner ||
        st.mode & 0o022
      )
        throw Error(storageError);
      await access(path, constants.R_OK | constants.W_OK | constants.X_OK);
    }
    if (create) {
      const current = await lstat(plan.root);
      if (current.dev !== original.dev || current.ino !== original.ino) throw Error(storageError);
    }
    const marker = join(project, ".mount-id");
    const identity = JSON.stringify([plan.uuid, plan.id, plan.volumes]);
    if (create) {
      const handle = await open(marker, "wx", 0o600);
      try {
        await handle.writeFile(identity);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    const file = await open(marker, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const st = await file.stat();
      if (
        st.dev !== expected.dev ||
        !st.isFile() ||
        st.size !== Buffer.byteLength(identity) ||
        (await file.readFile("utf8")) !== identity
      )
        throw Error(storageError);
    } finally {
      await file.close();
    }
    const check = await inspectExternalStorage();
    if (check.state !== "operativo" || check.uuid !== plan.uuid || check.path !== plan.root)
      throw Error(storageError);
  } finally {
    await anchor.close();
  }
}
