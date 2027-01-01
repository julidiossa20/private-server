import { execFile } from "node:child_process";
import { lstat, mkdir, readdir, readFile, realpath, rmdir } from "node:fs/promises";
import { posix } from "node:path";
import { promisify } from "node:util";
import {
  discoverImportVolumes,
  importFolder,
  importsRoot,
  mountOptions,
  parseMountInfo,
  volumeUuid,
} from "./local-imports.js";

const execute = promisify(execFile);

async function mountedImports() {
  return parseMountInfo(await readFile("/proc/self/mountinfo", "utf8")).filter(
    (row) => posix.dirname(row.path) === importsRoot,
  );
}

async function removeEmptyFolders() {
  const active = new Set((await mountedImports()).map((row) => posix.basename(row.path)));
  for (const name of await readdir(importsRoot).catch(() => [] as string[])) {
    if (active.has(name)) continue;
    await rmdir(posix.join(importsRoot, name)).catch(() => undefined);
  }
}

async function mount(uuid: string) {
  const volume = (await discoverImportVolumes()).find((v) => v.uuid === uuid);
  if (volume?.state === "montado") return;
  if (volume?.state !== "disponible" || !/^[\w.-]+$/.test(volume.device))
    throw Error("El disco no está disponible para importar.");
  const device = "/dev/" + volume.device;
  if ((await realpath("/dev/disk/by-uuid/" + uuid)) !== device)
    throw Error("La identidad del disco cambió.");
  await removeEmptyFolders();
  await mkdir(importsRoot, { mode: 0o755, recursive: true });
  const root = await lstat(importsRoot);
  if (!root.isDirectory() || root.uid !== 0) throw Error("Carpeta de importación no válida.");
  const target = posix.join(importsRoot, importFolder(volume.label, uuid));
  await mkdir(target, { mode: 0o755 });
  const { types, options } = mountOptions(volume.fs);
  let failure: unknown;
  for (const type of types) {
    try {
      await execute("/bin/mount", ["-t", type, "-o", options, "--", device, target], {
        timeout: 120000,
      });
      failure = undefined;
      break;
    } catch (error) {
      failure = error;
    }
  }
  const row = (await mountedImports()).find((r) => r.path === target);
  if (failure || !row?.options.includes("ro")) {
    if (row) await execute("/bin/umount", ["--", target]).catch(() => undefined);
    await rmdir(target).catch(() => undefined);
    throw Error("No se pudo montar el disco en modo de solo lectura.");
  }
}

async function unmount(uuid: string) {
  const volume = (await discoverImportVolumes()).find((v) => v.uuid === uuid);
  if (volume?.folder) {
    const target = posix.join(importsRoot, volume.folder);
    // No lazy unmount: a busy disk must stay mounted until its readers finish.
    await execute("/bin/umount", ["--", target], { timeout: 120000 }).catch(() => {
      throw Error("El disco está en uso.");
    });
  }
  await removeEmptyFolders();
}

const [action, input] = process.argv.slice(2);
const uuid = volumeUuid.safeParse(input);
if (!uuid.success || (action !== "mount" && action !== "unmount")) {
  console.error("Uso: import-mount mount|unmount <uuid>");
  process.exit(2);
}
try {
  await (action === "mount" ? mount(uuid.data) : unmount(uuid.data));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Operación no completada.");
  process.exit(1);
}
