import { readdir, readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { type Docker, ownsRepository } from "./retired-cleanup.js";
import { dockerJson } from "./system-inventory.js";

// Docker resources nobody uses: stopped containers of projects that no longer exist, images
// without a container, networks and volumes without references and the unused build cache.
// Anything linked to a deployment (running, stopped or retired), to the platform or needed
// to undo the last update stays protected. Older recovery points are only offered on request.

export type DockerKind = "container" | "image" | "network" | "volume" | "cache";
export type DockerStatus = "unused" | "recovery" | "protected";
export type DockerItem = {
  kind: DockerKind;
  id: string;
  name: string;
  /** Estimated space; layers shared with other images are not counted. */
  bytes?: number;
  status: DockerStatus;
  detail: string;
  /** Other items that must go first (containers that still point at an image or volume). */
  needs?: string[];
  /** Image tags, removed one by one before the image itself. */
  tags?: string[];
};
export const itemKey = (item: Pick<DockerItem, "kind" | "id">) => item.kind + ":" + item.id;

const labels = z.record(z.string(), z.string()).nullish();
const snapshotSchema = z.object({
  df: z.object({
    Images: z
      .array(
        z.object({
          Id: z.string(),
          Size: z.number(),
          SharedSize: z.number(),
          Containers: z.number(),
          RepoTags: z.array(z.string()).nullish(),
          RepoDigests: z.array(z.string()).nullish(),
        }),
      )
      .nullish(),
    Containers: z.array(z.object({ Id: z.string(), SizeRw: z.number().optional() })).nullish(),
    Volumes: z
      .array(
        z.object({
          Name: z.string(),
          Labels: labels,
          UsageData: z.object({ Size: z.number() }).nullish(),
        }),
      )
      .nullish(),
    BuildCache: z.array(z.object({ ID: z.string(), Size: z.number(), InUse: z.boolean() })).nullish(),
  }),
  containers: z.array(
    z.object({
      Id: z.string(),
      Names: z.array(z.string()).nullish(),
      ImageID: z.string(),
      State: z.string(),
      Labels: labels,
      Mounts: z.array(z.object({ Type: z.string().optional(), Name: z.string().optional() })).nullish(),
      NetworkSettings: z
        .object({
          Networks: z.record(z.string(), z.object({ NetworkID: z.string().optional() })).nullish(),
        })
        .nullish(),
    }),
  ),
  networks: z.array(
    z.object({
      Id: z.string(),
      Name: z.string(),
      Driver: z.string().optional(),
      Scope: z.string().optional(),
      Labels: labels,
    }),
  ),
});
export type DockerSnapshot = z.input<typeof snapshotSchema>;

export type DeploymentRefs = {
  name: string;
  /** Compose project: "ps-<name>" for native projects, "private-server-<hash>" otherwise. */
  project: string;
  retired: boolean;
  /** Current configuration files. */
  current: string;
  /** Files needed to undo the last update (rollback-images.json, previous.json). */
  rollback: string;
  /** Catalogs of older recovery points (revision-*.json). */
  history: string;
};

const platformProjects = new Set(["private-server-postgres-test"]);
const normalize = (repository: string) =>
  repository.replace(/^docker\.io\//, "").replace(/^library\//, "");

export function planDockerCleanup(
  raw: DockerSnapshot,
  deployments: DeploymentRefs[],
  platformImages: string[] = [],
): DockerItem[] {
  const snapshot = snapshotSchema.parse(raw);
  const byProject = new Map(deployments.map((d) => [d.project, d]));
  const names = deployments.map((d) => d.name);
  const platform = new Set(platformImages.map(normalize));
  const owner = (values: Record<string, string> | null | undefined) =>
    values?.["com.docker.compose.project"] ?? "";
  const describe = (d: DeploymentRefs) =>
    d.retired ? "el proyecto retirado " + d.name + " (papelera de despliegues)" : d.name;
  const sizes = new Map((snapshot.df.Containers ?? []).map((c) => [c.Id, c.SizeRw]));
  const items: DockerItem[] = [];

  const containers = snapshot.containers.map((c) => {
    const project = owner(c.Labels);
    const deployment = byProject.get(project);
    const name = (c.Names?.[0] ?? c.Id.slice(0, 12)).replace(/^\//, "");
    let status: DockerStatus = "unused";
    let detail = "Contenedor detenido de un proyecto que ya no existe.";
    if (deployment) {
      status = "protected";
      detail = "Pertenece a " + describe(deployment) + ".";
    } else if (platformProjects.has(project)) {
      status = "protected";
      detail = "Pertenece a Private Server.";
    } else if (!["exited", "created", "dead"].includes(c.State)) {
      status = "protected";
      detail = "Está en ejecución.";
    }
    const item: DockerItem = {
      kind: "container",
      id: c.Id,
      name,
      bytes: sizes.get(c.Id),
      status,
      detail,
    };
    items.push(item);
    return { source: c, item };
  });
  const users = (match: (c: (typeof containers)[number]["source"]) => boolean) =>
    containers.filter(({ source }) => match(source)).map(({ item }) => item);
  const blockedBy = (list: DockerItem[]) => list.find((item) => item.status === "protected");

  const text = (pick: (d: DeploymentRefs) => string) => deployments.map((d) => ({ d, text: pick(d) }));
  const current = text((d) => d.current);
  const rollback = text((d) => d.rollback);
  const history = text((d) => d.history);
  const mentions = (rows: { d: DeploymentRefs; text: string }[], values: string[]) =>
    rows.find(({ text }) => values.some((value) => value && text.includes(value)))?.d;

  for (const image of snapshot.df.Images ?? []) {
    const tags = (image.RepoTags ?? []).filter((tag) => tag !== "<none>:<none>");
    const digests = (image.RepoDigests ?? []).filter((digest) => !digest.startsWith("<none>"));
    const values = [image.Id, ...tags, ...digests];
    const repositories = tags.map((tag) => tag.slice(0, tag.lastIndexOf(":")));
    const bytes = Math.max(0, image.SharedSize >= 0 ? image.Size - image.SharedSize : image.Size);
    const using = users((c) => c.ImageID === image.Id);
    const blocker = blockedBy(using);
    const owned = deployments.find((d) =>
      repositories.some(
        (repository) =>
          ownsRepository(repository, d.name, names) ||
          repository === d.project ||
          repository.startsWith(d.project + "-"),
      ),
    );
    const name = tags[0] ?? digests[0]?.replace(/@sha256:.*/, "@…") ?? "Imagen sin etiqueta";
    let status: DockerStatus = "unused";
    let detail = using.length
      ? "Solo la usan contenedores detenidos que también se eliminarán."
      : tags.length
        ? "Ningún contenedor ni despliegue la usa."
        : "Imagen sin etiqueta ni contenedor.";
    const inUse = mentions(current, values) ?? owned;
    const undo = mentions(rollback, values);
    const older = mentions(history, values);
    if (blocker) {
      status = "protected";
      detail = "La usa el contenedor " + blocker.name + ". " + blocker.detail;
    } else if (repositories.some((repository) => platform.has(normalize(repository)))) {
      status = "protected";
      detail = "Imagen base autorizada para las pruebas de Private Server.";
    } else if (inUse) {
      status = "protected";
      detail = "Imagen de " + describe(inUse) + ".";
    } else if (undo) {
      status = "protected";
      detail = "Necesaria para deshacer la última actualización de " + describe(undo) + ".";
    } else if (older) {
      status = "recovery";
      detail =
        "Punto de recuperación anterior de " +
        describe(older) +
        ". Sin ella no podrás volver a esa versión.";
    }
    items.push({
      kind: "image",
      id: image.Id,
      name,
      tags,
      bytes,
      status,
      detail,
      needs: status === "protected" ? undefined : using.map(itemKey),
    });
  }

  const networkUsers = (id: string) =>
    users((c) =>
      Object.values(c.NetworkSettings?.Networks ?? {}).some((network) => network.NetworkID === id),
    );
  for (const network of snapshot.networks) {
    if (
      ["bridge", "host", "none"].includes(network.Name) ||
      network.Driver === "host" ||
      network.Driver === "null" ||
      network.Scope === "swarm"
    )
      continue;
    const deployment = byProject.get(owner(network.Labels));
    const using = networkUsers(network.Id);
    const blocker = blockedBy(using);
    let status: DockerStatus = "unused";
    let detail = "Red sin contenedores de un proyecto que ya no existe.";
    if (deployment) {
      status = "protected";
      detail = "Pertenece a " + describe(deployment) + ".";
    } else if (platformProjects.has(owner(network.Labels))) {
      status = "protected";
      detail = "Pertenece a Private Server.";
    } else if (blocker) {
      status = "protected";
      detail = "La usa el contenedor " + blocker.name + ".";
    }
    items.push({
      kind: "network",
      id: network.Id,
      name: network.Name,
      bytes: 0,
      status,
      detail,
      needs: status === "protected" ? undefined : using.map(itemKey),
    });
  }

  for (const volume of snapshot.df.Volumes ?? []) {
    const deployment = byProject.get(owner(volume.Labels));
    const using = users((c) =>
      (c.Mounts ?? []).some((mount) => mount.Type === "volume" && mount.Name === volume.Name),
    );
    const blocker = blockedBy(using);
    let status: DockerStatus = "unused";
    let detail = "Volumen sin contenedores. Puede contener datos que no se podrán recuperar.";
    if (deployment) {
      status = "protected";
      detail = "Datos de " + describe(deployment) + ".";
    } else if (platformProjects.has(owner(volume.Labels))) {
      status = "protected";
      detail = "Datos de Private Server.";
    } else if (blocker) {
      status = "protected";
      detail = "Lo usa el contenedor " + blocker.name + ".";
    }
    const size = volume.UsageData?.Size;
    items.push({
      kind: "volume",
      id: volume.Name,
      name: volume.Name,
      bytes: size !== undefined && size >= 0 ? size : undefined,
      status,
      detail,
      needs: status === "protected" ? undefined : using.map(itemKey),
    });
  }

  const cache = (snapshot.df.BuildCache ?? []).filter((entry) => !entry.InUse);
  if (cache.length)
    items.push({
      kind: "cache",
      id: "build",
      name: "Caché de compilación",
      bytes: cache.reduce((sum, entry) => sum + entry.Size, 0),
      status: "unused",
      detail: "Capas intermedias de compilaciones anteriores. Se regeneran si hacen falta.",
    });
  return items;
}

/** Keys that will be removed, with the containers each one needs removed first. */
export function expandSelection(
  items: DockerItem[],
  keys: string[],
  options: { includeRecovery: boolean; volumes: boolean },
) {
  const byKey = new Map(items.map((item) => [itemKey(item), item]));
  const allowed = (item: DockerItem | undefined): item is DockerItem =>
    !!item &&
    (item.status === "unused" || (item.status === "recovery" && options.includeRecovery)) &&
    (item.kind !== "volume" || options.volumes);
  const chosen = new Map<string, DockerItem>();
  const skipped: string[] = [];
  for (const key of keys) {
    const item = byKey.get(key);
    if (!allowed(item)) {
      skipped.push(key);
      continue;
    }
    const needs = (item.needs ?? []).map((need) => byKey.get(need));
    if (!needs.every(allowed)) {
      skipped.push(key);
      continue;
    }
    for (const need of needs) if (need) chosen.set(itemKey(need), need);
    chosen.set(key, item);
  }
  const order: DockerKind[] = ["container", "image", "network", "volume", "cache"];
  return {
    items: [...chosen.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)),
    skipped,
  };
}

/** Removes one resource; a resource that is already gone counts as removed. */
export async function removeDockerItem(docker: Docker, item: DockerItem) {
  const run = async (args: string[]) => {
    try {
      await docker(args);
    } catch (error) {
      const message = String((error as { stderr?: string }).stderr ?? error);
      if (!/no such (?:image|container|network|volume)|not found/i.test(message)) throw error;
    }
  };
  if (item.kind === "container") await run(["container", "rm", item.id]);
  else if (item.kind === "image") {
    // Never forced: Docker refuses if a container started using it meanwhile.
    for (const tag of item.tags ?? []) await run(["image", "rm", tag]);
    await run(["image", "rm", item.id]);
  } else if (item.kind === "network") await run(["network", "rm", item.id]);
  else if (item.kind === "volume") await run(["volume", "rm", item.name]);
  else await run(["builder", "prune", "--all", "--force"]);
}

/** Reads the state of every deployment split by what each file protects. */
export async function deploymentRefs(
  state: string,
  entries: { name: string; project: string; retired: boolean }[],
): Promise<DeploymentRefs[]> {
  const result: DeploymentRefs[] = [];
  for (const entry of entries) {
    const refs: DeploymentRefs = { ...entry, current: "", rollback: "", history: "" };
    const folder = join(state, entry.name);
    for (const item of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
      if (!item.isFile() || !item.name.endsWith(".json")) continue;
      const content = await readFile(join(folder, item.name), "utf8").catch(() => "");
      if (content.length > 2 * 1024 * 1024) continue;
      if (item.name.startsWith("revision-")) refs.history += "\n" + content;
      else if (item.name === "rollback-images.json" || item.name === "previous.json")
        refs.rollback += "\n" + content;
      else refs.current += "\n" + content;
    }
    result.push(refs);
  }
  return result;
}

export async function dockerSnapshot(): Promise<{ snapshot: DockerSnapshot; root: string }> {
  const [df, containers, networks, info] = await Promise.all([
    dockerJson("/system/df"),
    dockerJson("/containers/json?all=true"),
    dockerJson("/networks"),
    dockerJson("/info").catch(() => null),
  ]);
  const root = z.object({ DockerRootDir: z.string().startsWith("/") }).safeParse(info);
  return {
    snapshot: { df, containers, networks } as DockerSnapshot,
    root: root.success ? root.data.DockerRootDir : "/",
  };
}

export async function freeBytes(path: string) {
  const info = await statfs(path).catch(() => statfs("/"));
  return info.bavail * info.bsize;
}
