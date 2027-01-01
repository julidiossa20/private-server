import { createHash } from "node:crypto";
import { lstat, opendir, readdir, readFile, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export const revisionRoot = "/var/lib/private-server-projects";
export const archiveSelection = z.strictObject({
  confirmation: z.literal("LIBERAR"),
  ids: z
    .array(z.string().regex(/^[a-f0-9]{64}$/))
    .min(1)
    .max(100)
    .refine((a) => new Set(a).size === a.length),
});
export async function inspectRevisions(root: string, owner: number, device: number) {
  const secure = async (path: string) => {
    const info = await lstat(path);
    if (info.uid !== owner || info.dev !== device || info.mode & 0o022)
      throw Error("Ruta de revisión sin proteger.");
    return info;
  };
  const base = await secure(root);
  if (!base.isDirectory()) throw Error();
  const rows = [];
  for (const key of await readdir(root)) {
    if (!/^[a-f0-9]{40}-[a-f0-9]{64}$/.test(key)) continue;
    const dir = join(root, key);
    if (!(await secure(dir)).isDirectory() || !(await secure(join(dir, "source"))).isDirectory())
      throw Error();
    const marker = join(dir, "verified");
    const meta = await secure(marker);
    if (!meta.isFile() || meta.size > 4096) throw Error();
    const [, , digest] = z
      .tuple([z.string(), z.string(), z.string()])
      .parse(JSON.parse(await readFile(marker, "utf8")));
    if (digest !== key.slice(41)) throw Error();
    const path = join(dir, "archive.tar.gz");
    const file = await secure(path).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (!file || !file.isFile() || file.nlink !== 1) continue;
    const id = createHash("sha256")
      .update(JSON.stringify([key, file.dev, file.ino, file.size, file.ctimeMs]))
      .digest("hex");
    rows.push({ id, key, bytes: file.blocks * 512, age: Math.max(0, Date.now() - file.mtimeMs) });
  }
  return rows;
}
export async function cleanArchives(
  root: string,
  owner: number,
  device: number,
  request: unknown,
  onProgress?: (done: number, total: number) => void,
) {
  const { ids } = archiveSelection.parse(request);
  const found = await inspectRevisions(root, owner, device);
  const selected = found.filter((row) => ids.includes(row.id));
  if (selected.length !== ids.length) throw Error("Actualiza el inventario.");
  const free = async () => {
    const info = await statfs(root);
    return info.bavail * info.bsize;
  };
  const before = await free();
  const removed: string[] = [];
  for (const row of selected) {
    onProgress?.(removed.length, selected.length);
    try {
      await unlink(join(root, row.key, "archive.tar.gz"));
      removed.push(row.id);
    } catch {
      break;
    }
  }
  onProgress?.(removed.length, selected.length);
  return { removed, delta: (await free()) - before };
}

export async function platformSpace(state: string, external: string | undefined) {
  const system = (await lstat("/")).dev;
  const mount = external ? await lstat(external).catch(() => undefined) : undefined;
  const verified =
    mount?.isDirectory() && mount.dev !== system && mount.uid === 0 && !(mount.mode & 0o022);
  const totals = new Map<string, number>();
  const seen = new Set<string>();
  let remaining = 50000;
  const deadline = Date.now() + 2500;
  async function measure(path: string, category: string, device: number, depth = 0) {
    if (--remaining < 0 || Date.now() > deadline || depth > 32) throw Error();
    const stat = await lstat(path);
    if (stat.dev !== device || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
      throw Error();
    const identity = stat.dev + "-" + stat.ino;
    if (seen.has(identity)) return;
    seen.add(identity);
    totals.set(category, (totals.get(category) ?? 0) + stat.blocks * 512);
    if (!stat.isDirectory()) return;
    for await (const item of await opendir(path)) {
      let group = category;
      if (path === state && item.name.startsWith(".removed-")) group = "Configuraciones archivadas";
      if (category === "Gestión de proyectos") {
        if (item.name === "events.json") group = "Registros";
        if (item.name.startsWith("revision-")) group = "Historial de actualizaciones";
      }
      if (path === revisionRoot && item.name.startsWith("stage-")) group = "Extracciones temporales";
      await measure(join(path, item.name), group, device, depth + 1);
    }
  }
  const result = [];
  for (const [title, root, outside] of [
    ["Gestión de proyectos", state, false],
    ["Revisiones descargadas", revisionRoot, false],
    ["Puntos PostgreSQL", "/var/lib/private-server-recovery", false],
    ["Revisiones externas", ".projects", true],
    ["Copias anteriores", ".revisions", true],
  ] as const) {
    totals.clear();
    if (outside && !verified) {
      result.push({ title, outside, bytes: null });
      continue;
    }
    const path = outside ? join(external ?? "", root) : root;
    try {
      const item = await lstat(path).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (item) {
        if (!item.isDirectory() || item.uid !== 0 || item.mode & 0o022) throw Error();
        await measure(path, title, outside && mount ? mount.dev : system);
      }
      if (!totals.size) totals.set(title, 0);
      for (const [label, bytes] of totals) result.push({ title: label, outside, bytes });
    } catch {
      result.push({ title, outside, bytes: null });
    }
  }
  return result;
}
