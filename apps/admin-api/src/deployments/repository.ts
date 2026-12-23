import { parseDocument } from "yaml";
import { z } from "zod";
import { type NewDeployment, service } from "./contracts.js";

const ownerName = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i;
const repositoryName = /^[a-z\d_.-]{1,100}$/i;
const revisionName = /^[a-z\d][a-z\d._/-]{0,127}$/i;
const sha = z.string().regex(/^[a-f\d]{40}$/i);
const composeFile = /^(?:docker-)?compose(?:[.-][\da-z_-]+)*\.ya?ml$/i;
const maxFileSize = 96 * 1024;
type Fetch = typeof fetch;

function validRevision(value: string) {
  return (
    revisionName.test(value) &&
    !value.includes("..") &&
    !value.includes("//") &&
    value
      .split("/")
      .every((part) => !part.endsWith(".") && !part.endsWith(".lock") && !part.startsWith("."))
  );
}

export const repositoryInput = z.strictObject({
  url: z.string().max(512),
  revision: z.string().max(128).optional(),
  file: z.string().regex(composeFile).optional(),
});

export function parseRepository(input: z.infer<typeof repositoryInput>) {
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new Error("Indica una URL HTTPS de GitHub.");
  }
  if (
    url.protocol !== "https:" ||
    url.host !== "github.com" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Usa una URL pública de github.com sin credenciales ni parámetros.");
  }
  const [owner, rawRepository, section, ...branch] = url.pathname
    .replace(/^\//, "")
    .replace(/\/$/, "")
    .split("/");
  const repository = rawRepository?.replace(/\.git$/i, "");
  if (
    !owner ||
    !ownerName.test(owner) ||
    !repository ||
    !repositoryName.test(repository) ||
    repository === "." ||
    repository === ".." ||
    (section !== undefined && (section !== "tree" || branch.length === 0))
  ) {
    throw new Error("Usa una URL de repositorio o de rama en GitHub.");
  }
  let revision: string | undefined;
  try {
    revision =
      input.revision?.trim() || (branch.length ? decodeURIComponent(branch.join("/")) : undefined);
  } catch {
    throw new Error("La rama o revisión contiene caracteres inválidos.");
  }
  if (revision && !validRevision(revision)) throw new Error("La rama o revisión no es válida.");
  return { owner, repository, revision, file: input.file };
}

type Review = {
  services: { name: string; image: string | null; build: boolean }[];
  blockers: string[];
  deployableServices: NewDeployment["services"];
};

export function reviewCompose(text: string): Review {
  const review: Review = { services: [], blockers: [], deployableServices: [] };
  if (Buffer.byteLength(text) > maxFileSize)
    throw new Error("El archivo Compose supera el tamaño permitido.");
  const document = parseDocument(text, { strict: true, uniqueKeys: true, merge: true });
  if (document.errors.length) throw new Error("El YAML no es válido.");
  if (document.warnings.length)
    review.blockers.push("El YAML usa extensiones que esta revisión no admite.");
  let data: unknown;
  try {
    data = document.toJS({ maxAliasCount: 24 });
  } catch {
    throw new Error("El YAML excede el límite de alias y requiere revisión manual.");
  }
  const top = z.record(z.string(), z.unknown()).safeParse(data);
  const entries = z.record(z.string(), z.record(z.string(), z.unknown())).safeParse(top.data?.services);
  if (!top.success || !entries.success || !Object.keys(entries.data).length) {
    throw new Error("El archivo no contiene un mapa de servicios Compose.");
  }
  if (Object.keys(top.data).some((name) => name !== "services" && name !== "name")) {
    review.blockers.push("El archivo define opciones globales que requieren revisión manual.");
  }
  const definitions = Object.entries(entries.data);
  if (definitions.length > 4) review.blockers.push("El motor de prueba admite hasta cuatro servicios.");
  for (const [name, definition] of definitions.slice(0, 40)) {
    const image = typeof definition.image === "string" ? definition.image : null;
    const build = Object.hasOwn(definition, "build");
    review.services.push({ name, image, build });
    if (build) review.blockers.push(`${name}: requiere construir una imagen.`);
    const special = Object.keys(definition).filter((key) => key !== "image" && key !== "build");
    if (special.length)
      review.blockers.push(
        `${name}: opciones que requieren revisión: ${special.slice(0, 12).join(", ")}.`,
      );
    const normalized =
      image && /^[a-z\d._-]+\/[a-z\d._-]+:[a-z\d._-]+$/i.test(image) ? `docker.io/${image}` : image;
    const candidate = service.safeParse({ name, image: normalized });
    if (candidate.success) review.deployableServices.push(candidate.data);
    else if (!build)
      review.blockers.push(`${name}: indica una imagen Docker Hub con repositorio y etiqueta válidos.`);
  }
  return review;
}

async function github(path: string, fetcher: Fetch) {
  const response = await fetcher(`https://api.github.com${path}`, {
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "Private-Server",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 404)
      throw new Error("GitHub no encuentra la rama o el repositorio es privado.");
    if (response.status === 403 || response.status === 429)
      throw new Error("GitHub ha limitado temporalmente la consulta.");
    throw new Error("GitHub no pudo completar la consulta.");
  }
  if (!response.body) throw new Error("GitHub devolvió una respuesta vacía.");
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 512 * 1024) throw new Error("La respuesta de GitHub supera el tamaño permitido.");
      parts.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
}

export async function inspectRepository(input: z.infer<typeof repositoryInput>, fetcher: Fetch = fetch) {
  const source = parseRepository(input);
  const base = `/repos/${source.owner}/${source.repository}`;
  const ref =
    source.revision ??
    z.object({ default_branch: z.string().refine(validRevision) }).parse(await github(base, fetcher))
      .default_branch;
  const branch = ref.split("/").map(encodeURIComponent).join("/");
  const revision = sha.safeParse(ref).success
    ? ref
    : z
        .object({ object: z.object({ sha }) })
        .parse(await github(`${base}/git/ref/heads/${branch}`, fetcher)).object.sha;
  const commit = z
    .object({ tree: z.object({ sha }) })
    .parse(await github(`${base}/git/commits/${revision}`, fetcher));
  const result = z
    .object({
      truncated: z.boolean().optional(),
      tree: z.array(
        z.object({
          path: z.string(),
          mode: z.string(),
          type: z.string(),
          size: z.number().optional(),
          sha,
        }),
      ),
    })
    .parse(await github(`${base}/git/trees/${commit.tree.sha}`, fetcher));
  if (result.truncated) throw new Error("El árbol de GitHub está incompleto. La revisión se detuvo.");
  const files = result.tree.filter(
    (item) => item.type === "blob" && /^100(?:644|755)$/.test(item.mode) && composeFile.test(item.path),
  );
  const selected = source.file
    ? files.find((item) => item.path === source.file)
    : (files.find((item) =>
        ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"].includes(item.path),
      ) ?? files[0]);
  const info = {
    repository: `https://github.com/${source.owner}/${source.repository}`,
    reference: ref,
    commit: revision,
    files: files.map((item) => item.path),
    file: selected?.path ?? null,
  };
  if (!selected) return { ...info, review: null };
  if (selected.size === undefined || selected.size > maxFileSize) {
    throw new Error("El archivo Compose supera el tamaño permitido.");
  }
  const blob = z
    .object({ encoding: z.literal("base64"), content: z.string() })
    .parse(await github(`${base}/git/blobs/${selected.sha}`, fetcher));
  return { ...info, review: reviewCompose(Buffer.from(blob.content, "base64").toString("utf8")) };
}
