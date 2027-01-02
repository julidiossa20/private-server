import { createHash } from "node:crypto";
import { lstat, opendir, readdir, readFile, rm, statfs } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

// Definitive removal of a retired project's exclusive resources and cleanup of residual folders.
// Nothing here touches TerraMaster data, PostgreSQL recovery points, volumes or shared images.

export const revisionKey = /^[a-f0-9]{40}-[a-f0-9]{64}$/;
const residualAge = 60 * 60 * 1000;

export type ImageInfo = { id: string; tags: string[]; digests: string[]; size: number };
export type ImageVerdict = ImageInfo & { exclusive: boolean; reason?: string };

/** Compose names images it builds "<project>-<service>"; native projects use "ps-<name>". */
export function ownsRepository(repository: string, name: string, others: string[]) {
  const prefix = "ps-" + name + "-";
  if (repository !== "ps-" + name && !repository.startsWith(prefix)) return false;
  // "ps-photos-dev-web" belongs to "photos-dev", not to "photos".
  return !others.some((other) => {
    const longer = "ps-" + other + "-";
    return longer.length > prefix.length && longer.startsWith(prefix) && repository.startsWith(longer);
  });
}

export function classifyImages(input: {
  name: string;
  others: string[];
  images: ImageInfo[];
  /** Image ids used by any container, running or not. */
  inUse: Set<string>;
  /** Image references stored in the retired project's own state (digest references). */
  ownReferences: string[];
  /** Concatenated state of every other deployment, searched for ids, tags and digests. */
  otherState: string;
  /** Compose project of a non-native deployment ("private-server-<hash>"), fixed length. */
  project?: string;
}): ImageVerdict[] {
  const mine = (repository: string) =>
    ownsRepository(repository, input.name, input.others) ||
    (!!input.project && (repository === input.project || repository.startsWith(input.project + "-")));
  const result: ImageVerdict[] = [];
  for (const image of input.images) {
    const owned = image.tags.filter(
      (tag) => mine(tag.slice(0, tag.lastIndexOf(":"))) || input.ownReferences.includes(tag),
    );
    const referenced = input.ownReferences.some(
      (reference) => image.digests.includes(reference) || image.tags.includes(reference),
    );
    if (!owned.length && !referenced) continue;
    let reason: string | undefined;
    if (input.inUse.has(image.id)) reason = "La usa un contenedor existente.";
    else if (image.tags.some((tag) => !owned.includes(tag)))
      reason = "Comparte etiqueta con otra imagen o proyecto.";
    else if (
      [image.id, ...image.tags, ...image.digests].some((value) => input.otherState.includes(value))
    )
      reason = "Otro despliegue la referencia.";
    result.push({ ...image, exclusive: !reason, reason });
  }
  return result;
}

export function revisionKeys(text: string) {
  return new Set(text.match(/[a-f0-9]{40}-[a-f0-9]{64}/g) ?? []);
}

/**
 * References a project's own state keeps to images: pinned digests and the rollback tags
 * ("ps-recovery-<name>-<service>:<job>") created by recovery points. Ownership comes from
 * these references, never from the name alone.
 */
export function imageReferences(text: string) {
  return [
    ...text.matchAll(/[a-z0-9._/:-]+@sha256:[a-f0-9]{64}/g),
    ...text.matchAll(/ps-recovery-[a-z0-9][a-z0-9_.-]*:[a-f0-9]{24}/g),
  ].map((match) => match[0]);
}

/** Bounded size measurement that never follows symbolic links nor leaves the device. */
export async function measure(path: string, limit = 200_000) {
  const root = await lstat(path);
  let bytes = 0;
  let remaining = limit;
  const walk = async (current: string) => {
    const info = await lstat(current);
    if (info.dev !== root.dev || info.isSymbolicLink()) return;
    if (--remaining < 0) throw Error("Demasiados archivos para medir.");
    bytes += info.blocks * 512;
    if (!info.isDirectory()) return;
    for await (const item of await opendir(current)) await walk(join(current, item.name));
  };
  await walk(path);
  return bytes;
}

async function readState(directory: string) {
  let text = "";
  for (const item of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (!item.isFile()) continue;
    const info = await lstat(join(directory, item.name));
    if (info.size > 2 * 1024 * 1024) continue;
    text += "\n" + (await readFile(join(directory, item.name), "utf8"));
  }
  return text;
}

async function secureDirectory(path: string, device: number, owner = 0) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== owner || info.dev !== device || info.mode & 0o022)
    throw Error("Ruta sin proteger: " + path);
  return info;
}

export type Docker = (args: string[]) => Promise<string>;

export async function listImages(docker: Docker): Promise<ImageInfo[]> {
  const ids = [
    ...new Set((await docker(["image", "ls", "--quiet", "--no-trunc"])).split(/\s+/).filter(Boolean)),
  ];
  if (!ids.length) return [];
  const rows = await docker([
    "image",
    "inspect",
    "--format",
    "{{json .Id}}\t{{json .RepoTags}}\t{{json .RepoDigests}}\t{{.Size}}",
    ...ids,
  ]);
  return rows
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, tags, digests, size] = line.split("\t");
      return {
        id: z.string().parse(JSON.parse(id ?? "")),
        tags:
          z
            .array(z.string())
            .nullable()
            .parse(JSON.parse(tags ?? "null")) ?? [],
        digests:
          z
            .array(z.string())
            .nullable()
            .parse(JSON.parse(digests ?? "null")) ?? [],
        size: Number(size) || 0,
      };
    });
}

export async function imagesInUse(docker: Docker) {
  const containers = (await docker(["ps", "--all", "--quiet", "--no-trunc"]))
    .split(/\s+/)
    .filter(Boolean);
  if (!containers.length) return new Set<string>();
  const images = await docker(["inspect", "--format", "{{.Image}}", ...containers]);
  return new Set(images.split("\n").filter(Boolean));
}

export type RetiredPlan = {
  name: string;
  token: string;
  images: ImageVerdict[];
  revisions: { key: string; bytes: number; exclusive: boolean; reason?: string }[];
  /** Compose networks left behind by the project; Docker refuses to remove one still in use. */
  networks?: { id: string; name: string }[];
  state: { bytes: number };
  protected: string[];
  freeable: number;
};

export async function retiredPlan(options: {
  name: string;
  state: string;
  revisionRoot: string;
  others: string[];
  docker: Docker;
  dataFolder?: string;
  project?: string;
}): Promise<RetiredPlan> {
  const { name, state } = options;
  const own = await readState(join(state, name));
  let otherState = "";
  for (const other of options.others) otherState += await readState(join(state, other));
  const images = classifyImages({
    name,
    others: options.others,
    images: await listImages(options.docker),
    inUse: await imagesInUse(options.docker),
    ownReferences: imageReferences(own),
    otherState,
    project: options.project,
  });
  const device = (await lstat("/")).dev;
  const used = revisionKeys(otherState);
  const revisions = [];
  for (const key of revisionKeys(own)) {
    const path = join(options.revisionRoot, key);
    const found = await lstat(path).catch(() => undefined);
    if (!found) continue;
    await secureDirectory(path, device);
    const bytes = await measure(path);
    const exclusive = !used.has(key);
    revisions.push({ key, bytes, exclusive, reason: exclusive ? undefined : "Otro despliegue la usa." });
  }
  const stateBytes = await measure(join(state, name));
  const composeProject = options.project ?? "ps-" + name;
  const networks = (
    await options.docker([
      "network",
      "ls",
      "--filter",
      "label=com.docker.compose.project=" + composeProject,
      "--format",
      "{{.ID}} {{.Name}}",
    ])
  )
    .split("\n")
    .map((row) => row.trim().split(" "))
    .filter(([id, network]) => /^[a-f0-9]{12,64}$/.test(id ?? "") && network)
    .map(([id, network]) => ({ id: id as string, name: network as string }));
  const protectedItems = [
    options.dataFolder
      ? `Datos de la aplicación en TerraMaster (deployments/${options.dataFolder})`
      : "Datos persistentes en TerraMaster",
    "Puntos de recuperación de PostgreSQL",
    "Volúmenes de Docker y certificados",
    ...images.filter((image) => !image.exclusive).map((image) => "Imagen compartida " + label(image)),
    ...revisions
      .filter((revision) => !revision.exclusive)
      .map((revision) => "Revisión compartida " + revision.key.slice(0, 12)),
  ];
  const freeable =
    images.filter((image) => image.exclusive).reduce((sum, image) => sum + image.size, 0) +
    revisions
      .filter((revision) => revision.exclusive)
      .reduce((sum, revision) => sum + revision.bytes, 0) +
    stateBytes;
  const token = createHash("sha256")
    .update(
      JSON.stringify([
        name,
        images.map((image) => [image.id, image.exclusive]),
        revisions.map((revision) => [revision.key, revision.exclusive]),
        networks.map((network) => network.id),
      ]),
    )
    .digest("hex");
  return {
    name,
    token,
    images,
    revisions,
    networks,
    state: { bytes: stateBytes },
    protected: protectedItems,
    freeable,
  };
}

export function label(image: ImageInfo) {
  return image.tags[0] ?? image.digests[0] ?? image.id.slice(7, 19);
}

async function freeSpace(path: string) {
  const info = await statfs(path);
  return info.bavail * info.bsize;
}

export async function purgeRetired(
  plan: RetiredPlan,
  state: string,
  root: string,
  docker: Docker,
  onProgress?: (done: number, total: number) => void,
) {
  const before = await freeSpace("/");
  const failures: string[] = [];
  const removed: string[] = [];
  const total =
    plan.images.filter((item) => item.exclusive).length +
    plan.revisions.filter((item) => item.exclusive).length +
    (plan.networks?.length ?? 0) +
    1;
  const report = () => onProgress?.(Math.min(total, removed.length + failures.length), total);
  report();
  for (const image of plan.images.filter((item) => item.exclusive)) {
    try {
      // Never forced: Docker refuses if anything started using the image meanwhile.
      for (const tag of image.tags) await docker(["image", "rm", tag]);
      if (!image.tags.length) await docker(["image", "rm", image.id]);
      removed.push(label(image));
    } catch {
      failures.push("No se pudo retirar la imagen " + label(image) + ".");
    }
    report();
  }
  const device = (await lstat("/")).dev;
  for (const revision of plan.revisions.filter((item) => item.exclusive)) {
    if (!revisionKey.test(revision.key)) continue;
    const path = join(root, revision.key);
    try {
      await secureDirectory(path, device);
      await rm(path, { recursive: true });
      removed.push("Revisión " + revision.key.slice(0, 12));
    } catch {
      failures.push("No se pudo borrar la revisión " + revision.key.slice(0, 12) + ".");
    }
    report();
  }
  for (const network of plan.networks ?? []) {
    try {
      await docker(["network", "rm", network.id]);
      removed.push("Red " + network.name);
    } catch {
      failures.push("No se pudo retirar la red " + network.name + " (puede seguir en uso).");
    }
    report();
  }
  const directory = join(state, plan.name);
  // A partial purge keeps the project registered so the remaining items can be retried.
  if (failures.length)
    return {
      removed,
      failures,
      pending: true,
      freed: Math.max(0, (await freeSpace("/")) - before),
    };
  try {
    await secureDirectory(directory, device);
    await rm(directory, { recursive: true });
    removed.push("Configuración del proyecto");
  } catch {
    failures.push("No se pudo borrar la configuración del proyecto.");
  }
  return {
    removed,
    failures,
    pending: failures.length > 0,
    freed: Math.max(0, (await freeSpace("/")) - before),
  };
}

export type Residual = {
  kind: "archived" | "extraction" | "revision";
  name: string;
  bytes: number;
  age: number;
  /** Archived configurations that still cite this revision; they must go first. */
  archivedBy?: string[];
};

export const residualName = /^(?:\.removed-[a-f0-9-]{36}|stage-[a-f0-9]{24}|[a-f0-9]{40}-[a-f0-9]{64})$/;

/**
 * Revision keys cited by registered projects (kept) and by archived configurations of removed
 * projects (freed together with them). Registered projects include retired ones.
 */
async function revisionUsage(state: string) {
  let live = await readState(state);
  const archived = new Map<string, string[]>();
  for (const item of await readdir(state, { withFileTypes: true }).catch(() => [])) {
    if (!item.isDirectory()) continue;
    const text = await readState(join(state, item.name));
    if (!/^\.removed-[a-f0-9-]{36}$/.test(item.name)) {
      live += text;
      continue;
    }
    for (const key of revisionKeys(text)) archived.set(key, [...(archived.get(key) ?? []), item.name]);
  }
  return { live: revisionKeys(live), archived };
}

/**
 * Archived configurations (".removed-*"), interrupted extractions ("stage-*") and downloaded
 * revisions that no registered project references any more, all older than 1 h. The active
 * revision and the ones recovery points need are referenced by their state, so they never
 * appear. A revision cited only by archived configurations lists them in `archivedBy`.
 */
export async function residuals(state: string, root: string, now = Date.now(), owner = 0) {
  const device = (await lstat("/")).dev;
  const usage = await revisionUsage(state);
  const rows: Residual[] = [];
  for (const [base, kind, pattern] of [
    [state, "archived", /^\.removed-[a-f0-9-]{36}$/],
    [root, "extraction", /^stage-[a-f0-9]{24}$/],
    [root, "revision", revisionKey],
  ] as const) {
    for (const name of await readdir(base).catch(() => [] as string[])) {
      if (!pattern.test(name) || (kind === "revision" && usage.live.has(name))) continue;
      const path = join(base, name);
      const info = await secureDirectory(path, device, owner).catch(() => undefined);
      if (!info || now - info.mtimeMs < residualAge) continue;
      const archivedBy = kind === "revision" ? usage.archived.get(name) : undefined;
      rows.push({
        kind,
        name,
        bytes: await measure(path).catch(() => 0),
        age: now - info.mtimeMs,
        ...(archivedBy ? { archivedBy } : {}),
      });
    }
  }
  return rows;
}

/** Order of removal: archived configurations first, then what they released. */
export function residualPlan(rows: Residual[], names: string[]) {
  const wanted = new Set(names);
  const order = { archived: 0, extraction: 1, revision: 2 };
  return rows.filter((row) => wanted.has(row.name)).sort((a, b) => order[a.kind] - order[b.kind]);
}

export async function cleanResiduals(
  state: string,
  root: string,
  names: string[],
  onProgress?: (done: number, total: number, name: string) => void,
  owner = 0,
) {
  const before = await freeSpace("/");
  // Listed again right before deleting: anything referenced meanwhile is no longer a residual.
  const remove = residualPlan(await residuals(state, root, Date.now(), owner), names);
  const device = (await lstat("/")).dev;
  const removed: string[] = [];
  const failures: string[] = [];
  let done = 0;
  for (const row of remove) {
    onProgress?.(done, remove.length, row.name);
    const path = join(row.kind === "archived" ? state : root, row.name);
    try {
      await secureDirectory(path, device, owner);
      await rm(path, { recursive: true });
      removed.push(row.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") removed.push(row.name);
      else failures.push("No se pudo borrar " + row.name.slice(0, 20) + ".");
    }
    done++;
  }
  onProgress?.(done, remove.length, "");
  return { removed, failures, freed: Math.max(0, (await freeSpace("/")) - before) };
}
