import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { deploymentName, serviceName } from "./contracts.js";
import { checkWriteAccess, storageError } from "./mounts.js";

const exec = promisify(execFile);
const root = "/mnt/private-storage";
const schema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{24}$/),
  folder: deploymentName,
  uuid: z.string().uuid().or(z.literal("internal")),
  name: deploymentName,
  softwareOnly: z.boolean().optional(),
  protectedDatabase: z.boolean().optional(),
  stage: z.enum([
    "captured",
    "offline",
    "ready",
    "replace",
    "writable",
    "recovering",
    "previous",
    "complete",
  ]),
});
type Journal = z.infer<typeof schema>;
type Site = { folder: string; name: string; expectedUuid: string };
const actionFile = (dir: string) => join(dir, "upgrade.json");
async function syncFolder(dir: string) {
  const fd = await open(dir, "r");
  try {
    await fd.sync();
  } finally {
    await fd.close();
  }
}
export async function saveAtomic(file: string, body: string) {
  const temp = file + "-" + randomBytes(8).toString("hex") + ".new";
  const fd = await open(temp, "wx", 0o600);
  try {
    await fd.writeFile(body);
    await fd.sync();
  } finally {
    await fd.close();
  }
  await rename(temp, file);
  await syncFolder(dirname(file));
}
async function phase(dir: string, job: Journal, stage: Journal["stage"]) {
  await saveAtomic(actionFile(dir), JSON.stringify({ ...job, stage }));
  job.stage = stage;
}
const docker = async (args: string[]) =>
  (await exec("/usr/bin/docker", args, { timeout: 210000 })).stdout.trim();
async function disk(job: Journal) {
  if ((await checkWriteAccess()).uuid !== job.uuid) throw Error(storageError);
  const rootDev = (await lstat(root)).dev;
  const archive = join(root, ".revisions");
  if (!job.softwareOnly) await mkdir(archive, { recursive: true, mode: 0o700 });
  for (const f of job.softwareOnly
    ? [join(root, "deployments")]
    : [archive, join(root, "deployments")]) {
    const d = await lstat(f);
    if (!d.isDirectory() || d.mode & 0o022 || d.uid !== 0 || d.dev !== rootDev)
      throw Error(storageError);
  }
  return {
    live: join(root, "deployments", job.folder),
    copy: join(archive, job.id + "-prior"),
    failed: join(archive, job.id + "-failed"),
    dev: rootDev,
  };
}
async function exists(path: string, dev: number) {
  const info = await lstat(path).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (!info) return false;
  if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022 || info.dev !== dev)
    throw Error(storageError);
  return true;
}
export function checkCapacity(bytes: bigint, available: bigint, entries: bigint, free: bigint) {
  if (available < bytes + bytes / 10n + 536870912n || (free >= 0n && free < entries + 1024n))
    throw Error(
      "No hay espacio suficiente para conservar la revisión y sus datos. Revisa las copias del disco.",
    );
}
export async function beginRevision(dir: string, site: Site) {
  const job: Journal = {
    id: randomBytes(12).toString("hex"),
    folder: site.folder,
    uuid: site.expectedUuid,
    name: site.name,
    stage: "captured",
    softwareOnly: true,
  };
  if (job.uuid !== "internal") {
    const { live, dev } = await disk(job);
    if (!(await exists(live, dev))) throw Error(storageError);
  }
  const records = await docker([
    "ps",
    "--filter",
    "label=com.docker.compose.project=ps-" + site.name,
    "--format",
    '{{.ID}} {{.Label "com.docker.compose.service"}}',
  ]);
  const services: Record<string, { image: string; pull_policy: string }> = {};
  for (const row of records.split("\n")) {
    const [id, service] = row.split(" ");
    if (!id || !service || !/^[a-f0-9]{12,64}$/.test(id))
      throw Error("Falta una imagen instalada para la recuperación.");
    const key = serviceName.parse(service);
    const ref = await docker(["inspect", "--format", "{{.Image}}", id]);
    if (!/^sha256:[0-9a-f]{64}$/.test(ref)) throw Error("Imagen instalada desconocida.");
    const image = "ps-recovery-" + site.name + "-" + key + ":" + job.id;
    await docker(["image", "tag", ref, image]);
    if ((await docker(["image", "inspect", "--format", "{{.Id}}", image])) !== ref)
      throw Error("La imagen de recuperación no coincide.");
    services[key] = { image, pull_policy: "never" };
  }
  await saveAtomic(join(dir, "rollback-images.json"), JSON.stringify({ services }));
  await saveAtomic(join(dir, "previous.json"), await readFile(join(dir, "project.json"), "utf8"));
  const catalog = join(dir, "revision-" + job.id + ".json");
  await saveAtomic(
    join(dir, "revision-" + job.id + ".spec.json"),
    await readFile(join(dir, "previous.json"), "utf8"),
  );
  await saveAtomic(catalog, JSON.stringify({ ...job, created: new Date().toISOString(), services }));
  await phase(dir, job, "captured");
  return job;
}
export async function markRevision(
  dir: string,
  job: Journal,
  stage: "replace" | "writable" | "complete",
) {
  await phase(dir, job, stage);
}
export async function restoreRevision(
  dir: string,
  run: (op: "restore" | "detach") => Promise<void>,
  report: (msg: string) => Promise<void>,
  databaseRestore?: (id: string) => Promise<void>,
) {
  const raw = await readFile(actionFile(dir), "utf8").catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (!raw) return;
  const job = schema.parse(JSON.parse(raw));
  if (job.stage === "complete") return;
  if (job.name !== deploymentName.parse(dir.split("/").at(-1))) throw Error(storageError);
  if (job.uuid !== "internal") await disk(job);
  else if (!job.softwareOnly) throw Error(storageError);
  const previous = await readFile(join(dir, "previous.json"), "utf8");
  const identity = JSON.parse(previous);
  if (identity.name !== job.name || identity.folder !== job.folder || identity.expectedUuid !== job.uuid)
    throw Error(storageError);
  if (job.protectedDatabase) {
    if (!job.softwareOnly || job.uuid === "internal") throw Error(storageError);
    if (job.stage === "writable")
      throw Error(
        "La revisión pudo recibir escrituras. Se conserva la base activa. Revisa el punto " +
          job.id +
          " antes de decidir.",
      );
    if (job.stage === "replace") {
      if (!databaseRestore) throw Error("Falta recuperación PostgreSQL.");
      await report(
        "Comprobando copia de PostgreSQL en una base aislada antes de reactivar el software anterior",
      );
      await databaseRestore(job.id);
      await report("Esquema y accesos comprobados. Se conserva también la base de la revisión fallida.");
    }
  }
  if (!job.softwareOnly && (job.stage === "replace" || job.stage === "recovering")) {
    await report("Recuperando el almacenamiento anterior a las migraciones");
    await run("detach");
    await phase(dir, job, "recovering");
    const { live, failed, copy, dev } = await disk(job);
    if (await exists(copy, dev)) {
      if (await exists(live, dev)) {
        if (await exists(failed, dev)) throw Error(storageError);
        await rename(live, failed);
      }
      await rename(copy, live);
      await syncFolder(dirname(live));
      await syncFolder(dirname(copy));
    } else if (!(await exists(live, dev)) || !(await exists(failed, dev))) throw Error(storageError);
  }
  await saveAtomic(join(dir, "project.json"), previous);
  await phase(dir, job, "previous");
  await report("Comprobando las imágenes conservadas y la salud de la revisión anterior");
  await run("restore");
  await phase(dir, job, "complete");
  await report(
    job.protectedDatabase
      ? "Aplicación y PostgreSQL recuperados antes de reabrir el acceso."
      : job.softwareOnly
        ? "Software anterior operativo. Se mantiene la base activa."
        : "Revisión anterior recuperada con sus datos",
  );
  return identity;
}
