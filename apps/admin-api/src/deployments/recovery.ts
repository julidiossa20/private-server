import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, statfs } from "node:fs/promises";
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
  uuid: z.string().uuid(),
  name: deploymentName,
  stage: z.enum(["captured", "offline", "ready", "replace", "recovering", "previous", "complete"]),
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
  await mkdir(archive, { recursive: true, mode: 0o700 });
  for (const f of [archive, join(root, "deployments")]) {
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
async function checkSpace(path: string) {
  const result = await exec("/usr/bin/du", ["-x", "--block-size=1", "--summarize", "--", path], {
    timeout: 180000,
  });
  const nodes = await exec("/usr/bin/du", ["-x", "--inodes", "--summarize", "--", path], {
    timeout: 180000,
  });
  const stats = await statfs(path, { bigint: true });
  checkCapacity(
    BigInt(result.stdout.split("\t").at(0) ?? "invalid"),
    stats.bavail * stats.bsize,
    BigInt(nodes.stdout.split("\t").at(0) ?? "invalid"),
    stats.ffree,
  );
}
export async function beginRevision(dir: string, site: Site) {
  const job: Journal = {
    id: randomBytes(12).toString("hex"),
    folder: site.folder,
    uuid: site.expectedUuid,
    name: site.name,
    stage: "captured",
  };
  const { live, dev } = await disk(job);
  if (!(await exists(live, dev))) throw Error(storageError);
  await checkSpace(live);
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
export async function snapshotRevision(dir: string, job: Journal) {
  await phase(dir, job, "offline");
  const { live, copy } = await disk(job);
  if (await docker(["ps", "--filter", "label=com.docker.compose.project=ps-" + job.name, "-q"]))
    throw Error("Los servicios aún tienen escrituras activas.");
  await checkSpace(live);
  await disk(job);
  await exec("/usr/bin/cp", ["-ax", "--reflink=auto", "--", live, copy], { timeout: 3600000 });
  await exec("/usr/bin/sync", ["-f", copy]);
  await disk(job);
  await phase(dir, job, "ready");
}
export async function markRevision(dir: string, job: Journal, stage: "replace" | "complete") {
  await phase(dir, job, stage);
}
export async function restoreRevision(
  dir: string,
  run: (op: "restore" | "detach") => Promise<void>,
  report: (msg: string) => Promise<void>,
) {
  const raw = await readFile(actionFile(dir), "utf8").catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (!raw) return;
  const job = schema.parse(JSON.parse(raw));
  if (job.stage === "complete") return;
  if (job.name !== deploymentName.parse(dir.split("/").at(-1))) throw Error(storageError);
  await disk(job);
  const previous = await readFile(join(dir, "previous.json"), "utf8");
  const identity = JSON.parse(previous);
  if (identity.name !== job.name || identity.folder !== job.folder || identity.expectedUuid !== job.uuid)
    throw Error(storageError);
  if (job.stage === "replace" || job.stage === "recovering") {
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
  await report("Revisión anterior recuperada con sus datos");
  return identity;
}
