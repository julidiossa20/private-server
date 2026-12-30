import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { inspectExternalStorage } from "../storage.js";
import { deploymentName, serviceName } from "./contracts.js";

export function postgresCompatibility(version: string, image: string) {
  const match = /^(?:(?:docker\.io\/)?library\/)?postgres:(\d+)(?:[.-][\w.-]+)?$/.exec(image);
  if (!/^[1-9][0-9]$/.test(version) || !match)
    return "Revisa PG_VERSION y la etiqueta de PostgreSQL antes de iniciar.";
  if (Number(version) !== Number(match[1]))
    return (
      "Los datos son PostgreSQL " +
      version +
      ". Selecciona una revisión con PostgreSQL " +
      version +
      " antes de planificar el cambio a " +
      match[1] +
      "."
    );
  return null;
}
async function inspectDatabase(
  dir: string,
  device: number,
  depth = 0,
  relative = "",
): Promise<{ major: string; active: boolean; relative: string } | undefined> {
  const info = await lstat(dir);
  if (!info.isDirectory() || info.dev !== device || info.mode & 0o022) throw Error();
  const files = await readdir(dir);
  if (files.includes("PG_VERSION")) {
    const version = await open(join(dir, "PG_VERSION"), constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await version.stat();
      if (!stat.isFile() || stat.size > 10 || stat.nlink !== 1 || stat.dev !== device) throw Error();
      const major = (await version.readFile("utf8")).trim();
      if (!/^[1-9][0-9]$/.test(major)) throw Error();
      for (const key of ["base", "global", "pg_wal", "pg_tblspc"]) {
        const folder = await lstat(join(dir, key));
        if (!folder.isDirectory() || folder.dev !== device || folder.uid !== info.uid) throw Error();
      }
      const control = await lstat(join(dir, "global", "pg_control"));
      if (!control.isFile() || control.dev !== device || !control.size || control.uid !== info.uid)
        throw Error();
      return { major, relative, active: files.includes("postmaster.pid") };
    } finally {
      await version.close();
    }
  }
  if (depth >= 2) return;
  const candidates = files.filter((key) =>
    /^(?:[1-9][0-9]|main|data|pgdata|docker|postgresql)$/.test(key),
  );
  if (candidates.length > 1) throw Error();
  if (candidates[0])
    return inspectDatabase(
      join(dir, candidates[0]),
      device,
      depth + 1,
      relative ? join(relative, candidates[0]) : candidates[0],
    );
}

export async function inspectPersistedSite(uuid: string, folder: string) {
  const disk = await inspectExternalStorage();
  if (!disk.uuid || disk.uuid !== uuid || !disk.path || disk.state !== "operativo") throw Error();
  const mount = await lstat(disk.path);
  if (!mount.isDirectory() || mount.dev === (await lstat("/")).dev) throw Error();
  const parent = join(disk.path, "deployments");
  const site = join(parent, deploymentName.parse(folder));
  for (const path of [parent, site]) {
    const info = await lstat(path);
    if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022 || info.dev !== mount.dev)
      throw Error();
  }
  const volumes = [];
  for (const key of (await readdir(site)).sort()) {
    if (!serviceName.safeParse(key).success) continue;
    const dir = join(site, key);
    const item = await lstat(dir);
    if (!item.isDirectory() || item.dev !== mount.dev || item.mode & 0o022) throw Error();
    const pg = await inspectDatabase(dir, mount.dev);
    const count = (await readdir(dir)).length;
    volumes.push({ key, uid: item.uid, gid: item.gid, entries: count, pg });
  }
  const again = await inspectExternalStorage();
  if (
    again.uuid !== disk.uuid ||
    again.path !== disk.path ||
    again.state !== "operativo" ||
    (await lstat(disk.path)).dev !== mount.dev
  )
    throw Error();
  return { uuid, folder, volumes };
}

export const archiveSecret = z.string().min(16).max(256);
