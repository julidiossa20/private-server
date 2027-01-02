import { lstat, statfs } from "node:fs/promises";
import { request } from "node:http";
import { z } from "zod";
import { inspectExternalStorage } from "./storage.js";

const bytes = z.number().int().nonnegative();
const labels = z.record(z.string(), z.string()).nullish();
const report = z.object({
  LayersSize: bytes,
  Images: z
    .array(
      z.object({
        Id: z.string(),
        Size: bytes,
        SharedSize: z.number().int(),
        Containers: z.number().int(),
        RepoTags: z.array(z.string()).nullish(),
      }),
    )
    .nullish(),
  Containers: z
    .array(
      z.object({
        Id: z.string(),
        ImageID: z.string(),
        SizeRw: bytes.optional(),
        Labels: labels,
        State: z.string(),
      }),
    )
    .nullish(),
  Volumes: z
    .array(
      z.object({
        UsageData: z.object({ Size: z.number().int(), RefCount: z.number().int() }).nullish(),
        Labels: labels,
      }),
    )
    .nullish(),
  BuildCache: z
    .array(z.object({ ID: z.string(), Size: bytes, Shared: z.boolean().optional(), InUse: z.boolean() }))
    .nullish(),
});
export async function dockerJson(
  endpoint: "/system/df" | "/info" | "/networks" | "/containers/json?all=true",
) {
  return new Promise<unknown>((resolve, reject) => {
    const req = request(
      { socketPath: "/var/run/docker.sock", path: endpoint, method: "GET", timeout: 14000 },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 32 * 1024 ** 2) {
            res.destroy(Error("Inventario demasiado grande."));
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", reject);
        res.on("end", () => {
          try {
            if (res.statusCode !== 200) throw Error();
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(Error("Docker no devolvió un inventario verificable."));
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(Error("Docker tardó demasiado.")));
    req.on("error", reject);
    req.end();
  });
}

export function dockerInventory(raw: unknown, names: Map<string, string>) {
  const data = report.parse(raw);
  const containers = data.Containers ?? [];
  const images = new Map((data.Images ?? []).map((i) => [i.Id, i]));
  const cache = new Map((data.BuildCache ?? []).map((b) => [b.ID, b]));
  const layers = data.LayersSize;
  const writable = containers.every((c) => c.SizeRw !== undefined)
    ? containers.reduce((n, c) => n + (c.SizeRw ?? 0), 0)
    : null;
  const shared = [...images.values()].every((row) => row.SharedSize >= 0)
    ? layers - [...images.values()].reduce((sum, i) => sum + Math.max(0, i.Size - i.SharedSize), 0)
    : null;
  const cacheSize = [...cache.values()].reduce((n, b) => n + (!b.Shared ? b.Size : 0), 0);
  const estimate = [...cache.values()].reduce(
    (n, b) => n + (b.Shared === false && !b.InUse ? b.Size : 0),
    0,
  );
  const services = containers.map((c) => {
    const label = c.Labels?.["com.docker.compose.project"] ?? "";
    const service = c.Labels?.["com.docker.compose.service"] ?? "";
    return {
      id: c.Id.slice(0, 12),
      project: names.get(label) ?? "Sin asociar",
      service: /^[a-zA-Z0-9._-]{1,63}$/.test(service) ? service : "Contenedor",
      image: c.ImageID.replace(/^sha256:/, "").slice(0, 12),
      state: c.State,
      size: c.SizeRw ?? null,
    };
  });
  const volumes = data.Volumes ?? [];
  const dangling = [...images.values()].filter(
    (i) => i.Containers === 0 && !(i.RepoTags ?? []).some((tag) => tag !== "<none>:<none>"),
  );
  return {
    layers,
    shared: shared !== null && shared >= 0 ? shared : null,
    images: images.size,
    writable,
    cacheSize,
    estimate,
    unlinkedImages: [...images.values()].filter((i) => i.Containers === 0).length,
    dangling: dangling.length,
    danglingBytes: dangling.reduce((n, i) => n + Math.max(0, i.Size - Math.max(0, i.SharedSize)), 0),
    volumes: volumes.length,
    unusedVolumes: volumes.filter((v) => v.UsageData?.RefCount === 0).length,
    services,
  };
}

export async function systemInventory(names: Map<string, string>) {
  const [stats, disk, host, info, raw, networks] = await Promise.all([
    statfs("/"),
    inspectExternalStorage(),
    lstat("/"),
    dockerJson("/info").catch(() => null),
    dockerJson("/system/df").catch(() => null),
    dockerJson("/networks").catch(() => null),
  ]);
  const total = stats.blocks * stats.bsize;
  const free = stats.bfree * stats.bsize;
  const used = total - free;
  const available = stats.bavail * stats.bsize;
  const external = disk.uuid && disk.path ? await lstat(disk.path).catch(() => null) : null;
  const root = z.object({ DockerRootDir: z.string().startsWith("/") }).safeParse(info);
  const dockerDisk = root.success ? await lstat(root.data.DockerRootDir).catch(() => null) : null;
  const zone =
    !dockerDisk || !dockerDisk.isDirectory()
      ? "unknown"
      : dockerDisk.dev === host.dev
        ? "system"
        : dockerDisk.dev === external?.dev
          ? "external"
          : "other";
  const net = z.array(z.object({ Id: z.string() })).safeParse(networks);
  return {
    total,
    used,
    free,
    available,
    external: disk.uuid ?? null,
    zone,
    networks: net.success ? net.data.length : null,
    docker: raw ? dockerInventory(raw, names) : null,
  };
}
