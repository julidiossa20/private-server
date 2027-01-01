import { parseDocument } from "yaml";
import { z } from "zod";
import { analyzeServices, inventory } from "./analysis.js";
import { analyzeProject } from "./compose-review.js";
import { composePath, type NewDeployment, runtimeKey, service, serviceName } from "./contracts.js";

const ownerName = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i;
const repositoryName = /^[a-z\d_.-]{1,100}$/i;
const revisionName = /^[a-z\d][a-z\d._/-]{0,127}$/i;
const sha = z.string().regex(/^[a-f\d]{40}$/i);
const composeFile = composePath;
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
  file: composePath.optional(),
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

type Review = ReturnType<typeof analyzeServices> & {
  services: { name: string; image: string | null; build: boolean }[];
  blockers: string[];
  deployableServices: NewDeployment["services"];
};

export function reviewCompose(text: string): Review {
  const review: Review = { ...analyzeServices([]), services: [], blockers: [], deployableServices: [] };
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
  const declared = z.record(z.string(), z.strictObject({}).nullable()).safeParse(top.data.volumes ?? {});
  if (
    Object.keys(top.data).some(
      (name) => name !== "services" && name !== "name" && !(name === "volumes" && declared.success),
    )
  ) {
    review.blockers.push("El archivo define opciones globales que requieren revisión manual.");
  }
  const definitions = Object.entries(entries.data);
  Object.assign(review, analyzeServices(definitions.slice(0, 40)));
  if (definitions.some(([name]) => ["constructor", "prototype", "__proto__"].includes(name)))
    throw new Error("Nombre de servicio reservado.");
  if (
    review.variables.some(
      (v) => v.required && !Object.values(review.bindings).some((b) => Object.hasOwn(b, v.name)),
    )
  )
    review.blockers.push("Hay valores obligatorios sin asignación segura.");
  if (review.variables.some((v) => v.secret && v.uses.some((u) => u.includes("compilación"))))
    review.blockers.push("Se requiere revisar los secretos de compilación.");
  for (const [name, definition] of definitions.slice(0, 40)) {
    const image =
      typeof definition.image === "string" && /^[a-z0-9._/:@-]{1,180}$/i.test(definition.image)
        ? definition.image
        : null;
    const build = Object.hasOwn(definition, "build");
    if (image?.includes("postgres:")) {
      const match = /postgres:([0-9]+)/.exec(image);
      const major = Number(match?.[1]);
      const expected = major >= 18 ? "/var/lib/postgresql" : "/var/lib/postgresql/data";
      const mounts = review.volumes.filter((v) => v.service === name);
      if (!major || !mounts.some((v) => v.target === expected))
        review.blockers.push(
          name + ": confirma el directorio de datos de PostgreSQL para esta versión.",
        );
      if (major >= 18 && !/^(?:docker\.io\/library\/)?postgres:18-alpine$/.test(image))
        review.blockers.push(
          name +
            ": PostgreSQL " +
            major +
            " requiere revisar la inicialización, la identidad de usuario y el montaje en " +
            expected +
            ".",
        );
    }
    if (definition.volumes !== undefined && !Array.isArray(definition.volumes))
      review.blockers.push(name + ": formato de almacenamiento no compatible.");
    if (
      definition.environment &&
      Object.keys(review.bindings[name] ?? {}).some((k) =>
        /^(?:LD_|NODE_OPTIONS|BASH_ENV|ENV$|PATH$|PGDATA|POSTGRES_HOST_AUTH_METHOD|DOCKER_)/.test(k),
      )
    )
      review.blockers.push(name + ": variables reservadas del entorno.");
    if (definition.environment && typeof definition.environment === "object") {
      for (const v of Object.values(definition.environment)) {
        if (
          typeof v === "string" &&
          v.includes("$") &&
          !/^\$\{[A-Z_][A-Z0-9_]*(?::?[-?][^{}]*)?\}$/.test(v)
        )
          review.blockers.push(name + ": interpolación compleja pendiente.");
      }
    }
    review.services.push({ name, image, build });
    if (!serviceName.safeParse(name).success)
      review.blockers.push(
        "Revisa el identificador de servicio. Usa letras minúsculas, números o guiones.",
      );
    if (definition.env_file)
      review.blockers.push(
        name +
          ": necesita un archivo de entorno. Importa solo un ejemplo sin valores reales para revisar los nombres.",
      );
    if (build) review.blockers.push(`${name}: requiere construir una imagen.`);
    const mounts = review.volumes.filter((v) => v.service === name);
    const supported =
      mounts.length === 1 &&
      Array.isArray(definition.volumes) &&
      definition.volumes.length === 1 &&
      mounts.every(
        (v) =>
          v.kind === "volume" &&
          /^[a-z](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(v.source) &&
          Array.isArray(definition.volumes) &&
          definition.volumes[0] === v.source + ":" + v.target &&
          review.volumes.filter((x) => x.source === v.source).length === 1 &&
          ((v.target === "/data" &&
            /^(?:docker.io\/)?nginxinc\/nginx-unprivileged:/.test(image ?? "")) ||
            (v.target === "/var/lib/postgresql" &&
              /^(?:docker\.io\/library\/)?postgres:18-alpine$/.test(image ?? "")) ||
            (v.target === "/var/lib/postgresql/data" &&
              /^(?:docker.io\/library\/)?postgres:17[-.]/.test(image ?? ""))),
      );
    if (
      definition.privileged ||
      definition.devices ||
      definition.network_mode === "host" ||
      definition.pid === "host" ||
      definition.cap_add ||
      definition.userns_mode ||
      definition.volumes_from ||
      mounts.some((m) => m.kind === "bind" || m.source.includes("docker.sock"))
    )
      review.blockers.push(
        name + ": solicita acceso especial al equipo. No se concederán permisos automáticamente.",
      );
    const special = Object.keys(definition).filter(
      (key) =>
        key !== "image" &&
        key !== "build" &&
        !(key === "volumes" && supported) &&
        !(
          key === "environment" &&
          Object.keys(review.bindings[name] ?? {}).length > 0 &&
          !Array.isArray(definition.environment) &&
          Object.keys(definition.environment ?? {}).every((k) =>
            Object.hasOwn(review.bindings[name] ?? {}, k),
          )
        ),
    );
    if (special.length)
      review.blockers.push(
        `${name}: opciones que requieren revisión: ${special.slice(0, 12).join(", ")}.`,
      );
    const normalized =
      image && /^[a-z\d._-]+\/[a-z\d._-]+:[a-z\d._-]+$/i.test(image) ? `docker.io/${image}` : image;
    const candidate = service.safeParse({
      name,
      image:
        normalized && /^[a-z0-9._-]+:[a-z0-9._-]+$/i.test(normalized)
          ? "docker.io/library/" + normalized
          : normalized,
    });
    if (candidate.success) {
      review.deployableServices.push(candidate.data);
      if (
        candidate.data.image.startsWith("docker.io/library/postgres:") &&
        (!review.bindings[name]?.POSTGRES_PASSWORD ||
          Object.keys(review.bindings[name] ?? {}).some(
            (k) => !["POSTGRES_USER", "POSTGRES_DB", "POSTGRES_PASSWORD"].includes(k),
          ))
      )
        review.blockers.push(name + ": revisa las credenciales de inicialización.");
      const allowed = (
        process.env.PRIVATE_SERVER_TEST_IMAGES ??
        "docker.io/nginxinc/nginx-unprivileged,docker.io/library/busybox"
      )
        .split(",")
        .map((x) => x.trim());
      if (!allowed.includes(candidate.data.image.split(":")[0] ?? ""))
        review.blockers.push(name + ": imagen pendiente de autorización.");
    } else if (!build)
      review.blockers.push(`${name}: indica una imagen Docker Hub con repositorio y etiqueta válidos.`);
  }
  if (review.volumes.some((v) => !declared.success || !Object.hasOwn(declared.data, v.source)))
    review.blockers.push("Falta una declaración de volumen segura.");
  if (
    review.services.some(
      (s) =>
        s.image?.includes("postgres:") &&
        !review.volumes.some((v) => v.service === s.name && v.target !== "/data"),
    )
  )
    review.blockers.push("PostgreSQL requiere un directorio de datos externo compatible.");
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

function declaresContract(body: Buffer) {
  return /^(?:"x-private-server"|'x-private-server'|x-private-server)[ \t]*:/m.test(
    body.toString("utf8"),
  );
}
export async function inspectRepository(input: z.infer<typeof repositoryInput>, fetcher: Fetch = fetch) {
  const source = parseRepository(input);
  const overall = AbortSignal.timeout(24000);
  const bounded: Fetch = (url, options) =>
    fetcher(url, {
      ...options,
      signal: AbortSignal.any([overall, ...(options?.signal ? [options.signal] : [])]),
    });
  const request = (path: string) => github(path, bounded);

  const base = `/repos/${source.owner}/${source.repository}`;
  const ref =
    source.revision ??
    z.object({ default_branch: z.string().refine(validRevision) }).parse(await request(base))
      .default_branch;
  const branch = ref.split("/").map(encodeURIComponent).join("/");
  const revision = sha.safeParse(ref).success
    ? ref
    : z.object({ object: z.object({ sha }) }).parse(await request(`${base}/git/ref/heads/${branch}`))
        .object.sha;
  const commit = z
    .object({ tree: z.object({ sha }) })
    .parse(await request(`${base}/git/commits/${revision}`));
  const treeSchema = z.object({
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
  });
  const treeUrl = base + "/git/trees/" + commit.tree.sha;
  let result = treeSchema.parse(await request(treeUrl));
  if (result.tree.some((e) => e.type === "tree"))
    result = treeSchema.parse(await request(treeUrl + "?recursive=1"));
  if (result.tree.length > 6000) throw new Error("Demasiados archivos para analizar esta revisión.");
  if (result.truncated) throw new Error("El árbol de GitHub está incompleto. La revisión se detuvo.");
  const files = result.tree.filter(
    (item) =>
      item.type === "blob" &&
      /^100(?:644|755)$/.test(item.mode) &&
      composeFile.safeParse(item.path).success,
  );
  files.sort(
    (a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path),
  );
  const regular = result.tree.filter((i) => i.type === "blob" && /^100(?:644|755)$/.test(i.mode));
  const rank = (path: string) => {
    const filename = path.split("/").at(-1) ?? "";
    if (/^(?:docker-)?compose\.ya?ml$/i.test(filename)) return 0;
    if (/[.-](prod|production)\./i.test(filename)) return 1;
    if (/[.-](?:override|dev|local|test)\./i.test(filename)) return 3;
    return 2;
  };
  files.sort((a, b) => rank(a.path) - rank(b.path));
  let selected = source.file
    ? files.find((item) => item.path === source.file)
    : (files.find((item) =>
        ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"].includes(item.path),
      ) ?? files[0]);
  if (source.file && !selected) throw new Error("El archivo elegido no pertenece a esta revisión.");
  const info = {
    unsafeTree: result.tree.some(
      (entry) => entry.type !== "tree" && !/^100(?:644|755)$/.test(entry.mode),
    ),
    ...inventory(regular.map((i) => i.path)),
    repository: `https://github.com/${source.owner}/${source.repository}`,
    reference: ref,
    commit: revision,
    files: files.map((item) => item.path),
    file: selected?.path ?? null,
  };
  if (!selected) return { ...info, review: null };
  async function composeBlob(selected: (typeof files)[number]) {
    if (selected.size === undefined || selected.size > maxFileSize) {
      throw new Error("El archivo Compose supera el tamaño permitido.");
    }
    const blob = z
      .object({ encoding: z.literal("base64"), content: z.string() })
      .parse(await request(`${base}/git/blobs/${selected.sha}`));
    const raw = Buffer.from(blob.content, "base64");
    if (raw.length !== selected.size) throw Error("El tamaño del archivo no corresponde a la revisión.");

    return raw;
  }
  let raw = await composeBlob(selected);
  let reason: "requested" | "default" | "contract" | "production" | "first" = source.file
    ? "requested"
    : selected && /^(?:docker-)?compose\.ya?ml$/i.test(selected.path)
      ? "default"
      : selected && rank(selected.path) === 1 && !selected.path.includes("/")
        ? "production"
        : "first";
  const production = files.filter((f) => !f.path.includes("/") && rank(f.path) === 1);
  // Prefer an explicitly declared production contract over a development default.
  if (!source.file && !info.unsafeTree && !declaresContract(raw)) {
    const candidate = production[0];
    if (
      production.length === 1 &&
      candidate &&
      candidate !== selected &&
      candidate.size !== undefined &&
      candidate.size <= maxFileSize
    ) {
      const alternate = await composeBlob(candidate);
      if (declaresContract(alternate)) {
        selected = candidate;
        info.file = selected.path;
        raw = alternate;
        reason = "contract";
      }
    }
  }
  if (reason === "default" && declaresContract(raw)) reason = "contract";
  const selectionInfo = {
    reason,
    // Several root candidates without a declared contract: the person should confirm the file.
    ambiguous:
      !source.file &&
      reason !== "contract" &&
      files.filter((f) => !f.path.includes("/") && rank(f.path) <= 1).length > 1,
    candidates: files.map((f) => f.path).slice(0, 20),
  };
  function blocked(message: string) {
    return {
      ...info,
      review: {
        ...analyzeServices([]),
        blockers: [message],
        services: [],
        variables: [],
        details: [],
        volumes: [],
        bindings: {},
      },
    };
  }
  if (info.unsafeTree) return blocked("La revisión incluye enlaces o submódulos sin verificar.");
  let project: ReturnType<typeof analyzeProject>;
  try {
    project = analyzeProject(raw.toString("utf8"));
  } catch (cause) {
    const why =
      cause instanceof z.ZodError
        ? "Revisa la opción " + cause.issues[0]?.path.join(".")
        : cause instanceof Error
          ? cause.message
          : "Definición no admitida.";
    return blocked(why);
  }

  const diagnostic = reviewCompose(raw.toString("utf8"));
  const variables = [...project.variables];
  // Advisory keys only. Never copy defaults or bind documentation to a service.
  const paths = new Set([...info.examples, ...info.documentation, ...info.dockerfiles]);
  const hints = regular
    .filter(
      (entry) =>
        paths.has(entry.path) && entry.size !== undefined && entry.size <= Math.min(65536, maxFileSize),
    )
    .slice(0, 6);
  for (const entry of hints) {
    const file = await composeBlob(entry).catch(() => undefined);
    if (!file) continue;
    const pattern = info.examples.includes(entry.path)
      ? /^\s*(?:export\s+)?([A-Z][A-Z0-9_]{1,63})\s*=/gm
      : info.dockerfiles.includes(entry.path)
        ? /^[ \t]*ARG[ \t]+([A-Z][A-Z0-9_]{1,63})(?=[=\s]|$)/gm
        : /^[ \t]*\|[ \t]*`?([A-Z][A-Z0-9_]{1,63})`?[ \t]*\|/gm;
    for (const match of file.toString("utf8").matchAll(pattern)) {
      const key = match[1];
      if (!key || variables.length >= 100 || variables.some((v) => v.name === key)) continue;
      variables.push({
        name: key,
        required: false,
        secret: /PASSWORD|TOKEN|SECRET|KEY|URL|DSN|CREDENTIAL/i.test(key),
        uses: ["Referencia documental"],
      });
    }
  }
  const review = {
    ...diagnostic,
    blockers: [] as string[],
    bindings: { ...project.bindings, ...diagnostic.bindings },
    variables,
    volumes: project.mounts,
    details: Object.entries(project.model.services).map(([name, value]) => ({
      service: name,
      database: project.plan.postgres?.service === name,
      ports: project.entries.filter((e) => e.service === name).map((e) => String(e.target)),
      dependsOn: Array.isArray((value as { depends_on?: unknown }).depends_on)
        ? (value as { depends_on: string[] }).depends_on
        : Object.keys((value as { depends_on?: object }).depends_on ?? {}),
      args: [],
      profiles: (value as { profiles?: string[] }).profiles ?? [],
      healthcheck: Boolean((value as { healthcheck?: unknown }).healthcheck),
    })),
    services: Object.entries(project.model.services).map(([name, value]) => ({
      name,
      build: Boolean((value as { build?: unknown }).build),
      image:
        diagnostic.services.find((s) => s.name === name)?.image ??
        (value as { image?: string }).image ??
        null,
    })),
  };
  return {
    ...info,
    selection: selectionInfo,
    review,
    compose: {
      digest: project.digest,
      profiles: project.profiles,
      entries: project.entries,
      tasks: project.tasks,
      plan: project.plan,
      automatic: declaresContract(raw),
      temporary: project.allMounts.filter((m) => project.plan.temporary.includes(m.source)),
      version: project.plan.version ?? (declaresContract(raw) ? 1 : undefined),
    },
  };
}
