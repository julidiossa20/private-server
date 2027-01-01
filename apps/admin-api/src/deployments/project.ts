import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chown, lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { z } from "zod";
import { attachLocalImports } from "../local-imports.js";
import { revisionRoot as internalSources } from "../revision-space.js";
import { analyzeProject, keptMounts, selectedProject, selection } from "./compose-review.js";
import {
  deploymentName,
  type lifecycle,
  privateHostname,
  repositorySource,
  runtimeValues,
  serviceName,
} from "./contracts.js";
import { protectDatabase } from "./database-point.js";
import { installedDomains, webRoute } from "./domains.js";
import { inputIssues } from "./input-validation.js";
import { pendingCount } from "./migration-status.js";
import { checkWriteAccess, storageError } from "./mounts.js";
import { inspectNativeCompose } from "./native-compose.js";
import { beginRevision, markRevision, restoreRevision, saveAtomic } from "./recovery.js";
import { inspectPersistedSite } from "./recovery-inspection.js";
import { restorePoint } from "./restore-database.js";
import { checkExistingData } from "./reuse-validation.js";
import { installInputs, upgradeInputs } from "./runtime-inputs.js";

const execute = promisify(execFile);
const approval = z.strictObject({
  repository: repositorySource.shape.repository,
  defaults: runtimeValues.default({}),
  generated: z.array(z.string()).default([]),

  file: repositorySource.shape.file,
  name: deploymentName,
  archive: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  serviceEnvironment: z.record(serviceName, runtimeValues).optional(),
  subnetOffset: z.number().int().min(0).max(99).default(0),
  profiles: z.array(serviceName),
  owners: z.record(serviceName, z.number().int().positive()),
  database: serviceName.optional(),
  grants: z
    .string()
    .regex(/^[a-z0-9_/-]+\.sql$/)
    .optional(),
  migration: serviceName.optional(),
  init: z.object({ service: serviceName, args: z.array(z.string()) }).optional(),
  port: z.number().int().min(1024).max(65535).optional(),
});
export const nativeRequest = z.strictObject({
  name: deploymentName,
  source: repositorySource,
  folder: deploymentName,
  expectedUuid: z.string().uuid().or(z.literal("internal")),
  hostname: privateHostname.optional(),
  values: runtimeValues,
  replaceCommit: repositorySource.shape.commit.optional(),
  confirmed: z.literal(true),
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  compose: selection.optional(),
  upstream: z.number().int().min(1024).max(65535).optional(),
});
type Spec = z.infer<typeof nativeRequest>;
const root = "/mnt/private-storage";

async function sourceStore(key: string) {
  const found = await lstat(join(internalSources, key)).catch((e) => {
    if (e.code !== "ENOENT") throw e;
  });
  if (!found) return join(root, ".projects");
  if (!found.isDirectory() || found.dev !== (await lstat("/")).dev) throw Error(storageError);
  return internalSources;
}
async function verifyDisk(uuid: string) {
  if (uuid !== "internal" && (await checkWriteAccess()).uuid !== uuid) throw Error(storageError);
}
async function verify(spec: Spec, installed?: string) {
  await verifyDisk(spec.expectedUuid);
  if (spec.digest) {
    const key = spec.source.commit + "-" + spec.digest;
    const base = await sourceStore(key);
    const revision = join(base, key);
    const source = join(revision, "source");
    const expected = JSON.stringify([spec.source.repository, spec.source.file, spec.digest]);
    for (const path of [base, revision, source]) {
      const stat = await lstat(path);
      if (!stat.isDirectory() || stat.uid !== 0 || stat.mode & 0o022) throw Error(storageError);
    }
    if ((await readFile(join(revision, "verified"), "utf8")) !== expected)
      throw Error("La revisión no coincide.");
    const project = selectedProject(
      await readFile(join(source, spec.source.file), "utf8"),
      spec.compose ?? {},
      spec.upstream,
    );
    if (spec.expectedUuid === "internal" && (project.mounts.length || base !== internalSources))
      throw Error(storageError);
    if (project.digest !== spec.digest) throw Error("Cambió la revisión aprobada.");
    const policy = approval.parse({
      repository: spec.source.repository,
      file: spec.source.file,
      name: spec.name,
      profiles: project.profiles,
      owners: project.plan.owners,
      archive: spec.digest,
      port: project.web ? spec.upstream : undefined,
    });
    return { policy, source, project };
  }
  if (spec.expectedUuid === "internal") throw Error(storageError);
  if (!installed) throw Error("Falta la revisión firmada del formulario.");
  const approved = approval.parse(
    JSON.parse(await readFile(join(installed, "installed-contract.json"), "utf8")),
  );
  const revision = join(
    root,
    ".projects",
    spec.source.commit + (approved?.archive ? "-" + approved.name : ""),
  );
  for (const dir of [join(root, ".projects"), revision, join(revision, "source")]) {
    const info = await lstat(dir);
    if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
      throw Error("Revisión sin proteger.");
  }
  const policy = approved;
  if (!policy) throw Error("Falta aprobación.");
  if (policy.repository !== spec.source.repository || policy.file !== spec.source.file)
    throw Error("Falta autorización para esta revisión y proyecto.");
  return { policy, source: join(revision, "source"), project: undefined };
}

export async function installedSettings(dir: string, name: string) {
  const spec = nativeRequest.parse(JSON.parse(await readFile(join(dir, "project.json"), "utf8")));
  if (spec.name !== name) throw Error("No coincide el proyecto instalado.");
  const { project: checked, policy, source } = await verify(spec, dir);
  // A legacy approval fixes service overrides and generated inputs. Never infer new write access.
  const legacy = new Set([...policy.generated, ...Object.keys(policy.defaults)]);
  const project = checked ?? analyzeProject(await readFile(join(source, spec.source.file), "utf8"));
  const fields = project.variables.map((v) => {
    const value = spec.values[v.name];
    const managed =
      (!checked && (!Object.hasOwn(spec.values, v.name) || legacy.has(v.name))) ||
      !!v.input?.automatic ||
      v.name === checked?.origins ||
      v.name === project.plan.postgres?.connection ||
      v.name === project.plan.proxy?.key ||
      v.name === project.plan.proxy?.gateway ||
      project.tasks.some((task) => v.uses.includes(task));
    const secret =
      v.secret ||
      v.input?.kind === "secret" ||
      v.input?.kind === "password" ||
      /PASS|PRIVATE|AUTH|SIGNING|CREDENTIAL/i.test(v.name);
    return {
      name: v.name,
      secret,
      managed,
      required: v.required,
      configured: Boolean(value),
      uses: v.uses,
      value: secret || managed || value?.includes("@secret:") ? undefined : value,
      kind: v.input?.kind,
      help: v.input?.help,
      options: v.input?.options,
    };
  });
  return { spec, project, fields };
}
export function changedSettings(
  { spec, project, fields }: Awaited<ReturnType<typeof installedSettings>>,
  patch: Record<string, string>,
  remove: string[] = [],
) {
  const values = { ...spec.values };
  for (const [name, v] of Object.entries(patch)) {
    const f = fields.find((f) => f.name === name);
    if (!f || f.managed || !v.trim() || v.includes("@secret:"))
      throw Error("Variable protegida o sin valor permitido.");
    values[name] = v;
  }
  for (const key of remove) {
    const field = fields.find((v) => v.name === key);
    if (!field || field.managed || field.required || Object.hasOwn(patch, key) || !field.configured)
      throw Error("Solo se pueden retirar valores opcionales configurados y editables.");
    delete values[key];
  }
  const issues = inputIssues(project.variables, patch, true);
  if (
    Object.keys(issues).length ||
    project.variables.some((v) => v.required && !v.input?.automatic && !values[v.name])
  )
    throw Error("Revisa las variables obligatorias y sus formatos.");
  return nativeRequest.parse({ ...spec, values });
}

export async function projectOperation(
  dir: string,
  operation:
    | z.infer<typeof lifecycle>["operation"]
    | "install"
    | "restore"
    | "detach"
    | "reconnect"
    | "preflight"
    | "switch"
    | "restore-point"
    | "checkpoint"
    | "migrate",
  report: (
    message: string,
    progress?: { done: number; total: number },
  ) => Promise<void> = async () => {},
  proposed?: Spec,
  assessment?: { id: string; database: boolean; beforeWriters?: () => Promise<void> },
) {
  const spec =
    (operation === "preflight" || operation === "checkpoint") && proposed
      ? proposed
      : nativeRequest.parse(JSON.parse(await readFile(join(dir, "project.json"), "utf8")));
  const reconnect = operation === "reconnect";
  if (operation === "stop") {
    await report("Deteniendo contenedores por etiqueta sin acceder a los datos");
    const ids = (
      await execute("/usr/bin/docker", [
        "ps",
        "--quiet",
        "--filter",
        "label=com.docker.compose.project=ps-" + spec.name,
      ])
    ).stdout
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    for (const id of ids) {
      if (!/^[a-f0-9]{12,64}$/.test(id)) throw Error("Identificador de contenedor no válido");
      await execute("/usr/bin/docker", ["stop", "--time", "45", id], { timeout: 65000 });
    }
    return;
  }
  const override = join(dir, "persistent.json");
  if (
    operation === "install" &&
    spec.digest &&
    (await readFile(join(dir, "initialized"), "utf8").catch(() => undefined))
  )
    operation = "start";
  if (
    !["stop", "retire", "reconnect"].includes(operation) &&
    (await lstat(join(dir, "reuse-only")).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    })) &&
    !(await lstat(join(dir, "initialized")).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    }))
  )
    throw Error("Recuperación pendiente. No se permite inicializar los datos.");
  if (operation === "retire" || operation === "install") {
    const label = "label=com.docker.compose.project=ps-" + spec.name;
    const existing = await execute("/usr/bin/docker", ["ps", "--all", "--quiet", "--filter", label]);
    if (operation === "retire" && !existing.stdout.trim()) {
      await report("Sin contenedores vinculados. Se conservan las carpetas y los volúmenes.");
      return;
    }
    if (
      operation === "install" &&
      existing.stdout.trim() &&
      !(await lstat(override).catch(() => undefined))
    )
      throw Error("Hay contenedores anteriores. Revisa el nombre del proyecto.");
  }
  const { policy, source, project } = await verify(spec, dir);
  if (project) {
    const workingDir = dirname(join(source, spec.source.file));
    for (const entry of Object.values(project.model.services)) {
      const svc = entry as { volumes?: unknown[] };
      for (const binding of svc.volumes ?? []) {
        if (typeof binding !== "string" || !binding.startsWith("./") || !binding.endsWith(":ro"))
          continue;
        const folder = join(workingDir, binding.split(":")[0] ?? "");
        if (!folder.startsWith(source + "/")) throw Error(storageError);
        if (
          !(await lstat(folder).catch((e) => {
            if (e.code !== "ENOENT") throw e;
          }))
        ) {
          await mkdir(folder, { mode: 0o755, recursive: true });
          await execute("/usr/bin/chmod", ["755", folder]);
        }
      }
    }
  }
  if (project?.plan.proxy) {
    const contract = project.plan.proxy;
    const network = join(dir, "network.json");
    const allocation = await readFile(network, "utf8").catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    const subnet = allocation
      ? z
          .string()
          .regex(/^172\.2[89]\.\d{1,3}\.(?:0|32|64|96|128|160|192|224)$/)
          .parse(JSON.parse(allocation))
      : await allocateNetwork();
    if (!allocation) await saveAtomic(network, JSON.stringify(subnet));
    const octets = subnet.split(".");
    const ip = octets.slice(0, 3).join(".") + "." + (Number(octets[3]) + 10);
    const net = project.model.networks[contract.network] as Record<string, unknown>;
    net.ipam = { config: [{ subnet: subnet + "/27" }] };
    const front = project.model.services[contract.service] as Record<string, unknown>;
    const attach = (
      Array.isArray(front.networks)
        ? Object.fromEntries(front.networks.map((k) => [k, {}]))
        : front.networks
    ) as Record<string, object>;
    attach[contract.network] = { ...attach[contract.network], ipv4_address: ip };
    front.networks = attach;
    if (contract.gateway) {
      const gateway = octets.slice(0, 3).join(".") + "." + (Number(octets[3]) + 1);
      const input = z.record(z.string(), z.unknown()).parse(front.environment ?? {});
      input[contract.gateway] = gateway;
      front.environment = input;
    }
    for (const target of contract.services) {
      const service = project.model.services[target] as Record<string, unknown>;
      const env = z.record(z.string(), z.unknown()).parse(service.environment);
      if (!Object.hasOwn(env, contract.key)) throw Error("Falta la variable que autoriza el proxy.");
      env[contract.key] = ip;
      service.environment = env;
    }
  }
  if (project) await attachLocalImports(project.model, project.imports);
  const resolved = join(dir, "definition-" + spec.source.commit + "-" + (spec.digest ?? "") + ".json");
  if (project) {
    if (operation === "install" && !(await lstat(override).catch(() => undefined))) await logReview();
    async function logReview() {
      await report(
        "Revisión aprobada · " + spec.source.commit.slice(0, 12) + " · " + project?.digest.slice(0, 12),
      );
    }
    const definition = JSON.stringify(project.model);
    if ((await readFile(resolved, "utf8").catch(() => "")) !== definition)
      await writeFile(resolved, definition, { mode: 0o600 });
  }
  const definition = project ? resolved : spec.source.file;
  if (project && (operation === "update" || operation === "preflight" || operation === "checkpoint")) {
    const current = JSON.parse(await readFile(override, "utf8"));
    const keys = Object.keys(current.volumes).sort();
    const targets = Array.from(new Set(keptMounts(project, keys).map((m) => m.source))).sort();
    if (JSON.stringify(keys) !== JSON.stringify(targets))
      throw Error("Volumen incompatible con la revisión instalada.");
  }

  const args = [
    "compose",
    "--project-name",
    "ps-" + spec.name,
    "--project-directory",
    project ? dirname(join(source, spec.source.file)) : source,
    "--env-file",
    "/dev/null",
    "-f",
    definition,
    "-f",
    override,
  ];
  if (
    operation === "restore" ||
    (["start", "restart"].includes(operation) &&
      (await readFile(join(dir, "pinned.json"), "utf8").catch((e) => {
        if (e.code !== "ENOENT") throw e;
      })))
  ) {
    args.push("-f", join(dir, operation === "restore" ? "rollback-images.json" : "pinned.json"));
  }
  if (policy.serviceEnvironment && !project) {
    const envOverride = join(dir, "service-environment.json");
    const services = Object.fromEntries(
      Object.entries(policy.serviceEnvironment).map(([name, environment]) => [name, { environment }]),
    );
    const text = JSON.stringify({ services });
    if ((await readFile(envOverride, "utf8").catch(() => undefined)) !== text)
      await writeFile(envOverride, text, { mode: 0o600 });
    args.push("-f", envOverride);
  }
  for (const profile of policy.profiles) args.push("--profile", profile);
  let total = 0;
  let doneCount = 0;
  function log(message: string) {
    return report(message, total ? { done: doneCount, total } : undefined);
  }
  async function compose(command: string[], input?: string) {
    await verifyDisk(spec.expectedUuid);
    const stage = command.includes("build")
      ? "Compilando imágenes"
      : command[0] === "run"
        ? "Preparando el servicio " +
          serviceName.parse(command[3] === "--no-deps" ? command[4] : command[3])
        : command[0] === "exec"
          ? "Configurando permisos de la base de datos"
          : command[0] === "up"
            ? "Arrancando servicios y verificando salud"
            : command[0] === "down"
              ? "Retirando contenedores y redes"
              : command[0] === "stop"
                ? "Deteniendo los servicios"
                : "Validando Docker Compose";
    const startedAt = Date.now();
    await log(stage);
    const child = execute("/usr/bin/docker", [...args, ...command], {
      cwd: source,
      env: {
        ...spec.values,
        PATH: "/usr/bin:/bin",
        HOME: dir,
        COMPOSE_PARALLEL_LIMIT: "1",
        BUILDKIT_NO_CLIENT_TOKEN: "1",
      },
      timeout: 3600000,
      maxBuffer: 4194304,
    });
    // Never persist raw image output: steps often include build arguments and expanded values.
    let updates = Promise.resolve();
    let lastAt = 0;
    if (command.includes("build")) {
      const service = serviceName.safeParse(command.at(-1)).data ?? "conjunto";
      const readBuild = (chunk: Buffer) => {
        if (Date.now() - lastAt < 9000) return;
        const part = /\bStep (\d{1,4})\/(\d{1,4})\b|\[[^\]\n]{1,85} (\d{1,4})\/(\d{1,4})\]/i.exec(
          chunk.toString("utf8"),
        );
        if (!part) return;
        const step = Number(part[1] ?? part[3]),
          count = Number(part[2] ?? part[4]);
        if (!step || step > count) return;
        lastAt = Date.now();
        updates = updates
          .then(() =>
            log("Compilación · " + service + " · paso " + step + " de " + count + " de la fase actual"),
          )
          .catch(() => undefined);
      };
      child.child.stdout?.on("data", readBuild);
      child.child.stderr?.on("data", readBuild);
    }
    child.child.stdin?.on("error", () => {}).end(input);
    const done = await child.catch(async (err) => {
      const reason = typeof err.code === "number" ? "salida " + err.code : "ejecución interrumpida";
      await updates;
      const why = String(err.stderr ?? "");
      const safe = /dial tcp: lookup|name resolution|no such host/i.test(why)
        ? " · DNS del registro o del contenedor inaccesible"
        : /no space left/i.test(why)
          ? " · Falta espacio en disco"
          : /permission denied|access denied/i.test(why)
            ? " · Verifica el usuario, el propietario del volumen y los permisos"
            : /does not exist|not found|no such file/i.test(why)
              ? " · Falta un recurso del proyecto"
              : /unhealthy|healthcheck/i.test(why)
                ? " · Falló la comprobación de salud"
                : /connection refused/i.test(why)
                  ? " · Una dependencia rechazó la conexión"
                  : /failed to authorize/i.test(why)
                    ? " · El registro rechazó la descarga"
                    : "";
      await log(stage + " · " + reason + safe + " · " + (Date.now() - startedAt) + " ms");
      if (command[0] === "up" && project) {
        for (const service of project.required ?? []) {
          const result = await execute(
            "/usr/bin/docker",
            [...args, "logs", "--no-color", "--tail", "60", serviceName.parse(service)],
            {
              cwd: source,
              env: { ...spec.values, PATH: "/usr/bin:/bin", HOME: dir },
              timeout: 5000,
              maxBuffer: 131072,
            },
          ).catch(() => undefined);
          if (!result) continue;
          const output = result.stdout + "\n" + result.stderr;
          if (/permission denied for table similarity_queue/i.test(output))
            await log(
              "Fallo · " +
                service +
                " · PostgreSQL denegó el bloqueo de similarity_queue. Revisa el permiso UPDATE de la cola.",
            );
          else if (/permission denied for (table|schema|sequence)/i.test(output))
            await log(
              "Fallo · " + service + " · PostgreSQL denegó acceso a un recurso de la base de datos.",
            );
        }
      }
      throw err;
    });
    await updates;
    doneCount++;
    await log(stage + " · correcto · " + (Date.now() - startedAt) + " ms");
    return done.stdout;
  }
  if (operation === "detach") {
    await compose(["--profile", "*", "down", "--timeout", "45", "--remove-orphans"]);
    return;
  }
  if (operation === "retire") {
    await compose(["--profile", "*", "down", "--timeout", "30"]);
    return;
  }

  if (
    reconnect &&
    (await lstat(override).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    }))
  )
    throw Error(storageError);
  if ((!reconnect && operation !== "install") || (await lstat(override).catch(() => undefined))) {
    const metadata = JSON.parse(await readFile(override, "utf8"));
    if (spec.expectedUuid === "internal") {
      if (Object.keys(metadata.volumes).length) throw Error(storageError);
    } else {
      const base = await lstat(join(root, "deployments", spec.folder));
      if (
        !base.isDirectory() ||
        base.uid !== 0 ||
        base.mode & 0o022 ||
        base.dev !== (await lstat(root)).dev
      )
        throw Error(storageError);
      for (const [name, v] of Object.entries(metadata.volumes)) {
        const path = join(root, "deployments", spec.folder, serviceName.parse(name));
        const info = await lstat(path);
        const volume = z.object({ driver_opts: z.object({ device: z.literal(path) }) }).parse(v);
        if (
          !info.isDirectory() ||
          info.dev !== (await lstat(root)).dev ||
          volume.driver_opts.device !== path
        )
          throw Error(storageError);
        if (operation === "install" && !(await lstat(join(dir, "initialized")).catch(() => undefined)))
          continue;
        const mount = await execute("/usr/bin/docker", [
          "volume",
          "inspect",
          "--format",
          "{{.Options.device}}",
          z.object({ name: z.string().regex(/^ps-[a-z0-9_-]+$/) }).safeParse(v).success
            ? String((v as { name: string }).name)
            : "ps-" + spec.name + "_" + name,
        ]);
        if (
          operation === "install" &&
          !(await lstat(join(dir, "initialized")).catch(() => undefined)) &&
          !mount.stdout.trim()
        )
          continue;
        if (mount.stdout.trim() !== path) throw Error(storageError);
      }
    }
  }
  if (operation === "restart") await compose(["stop"]);
  if ((operation === "install" || reconnect) && !(await lstat(override).catch(() => undefined))) {
    if (reconnect) {
      if (!project) throw Error(storageError);
      const db = spec.compose?.postgres ?? project.plan.postgres;
      if (spec.expectedUuid === "internal" || !db || !project.plan.migrationCheck)
        throw Error("La revisión carece de contrato de migraciones.");
      const observed = await inspectPersistedSite(spec.expectedUuid, spec.folder);
      checkExistingData(
        observed,
        keptMounts(
          project,
          observed.volumes.map((v) => v.key),
        ),
        db.service,
        project.model.services[db.service],
        policy.owners,
      );
      await report("Volúmenes verificados · Reutilizando carpetas sin inicializar datos");
    } else await report("Preparando una carpeta independiente en el volumen registrado");
    const namespace = "ps-" + spec.name + "-" + randomBytes(8).toString("hex");

    const services = await inspectNativeCompose(
      dirname(join(source, spec.source.file)),
      definition,
      spec.values,
    );
    const builds = services
      .filter(
        (s) =>
          s.build && (!project || project.required.includes(s.name) || project.tasks.includes(s.name)),
      )
      .map((s) => s.name);

    total = 2 + builds.length + (project?.tasks.length ?? 0);
    await log("Almacenamiento verificado · preparados " + services.length + " servicios");
    const base = join(root, "deployments", spec.folder);
    let device: number | undefined;
    if (spec.expectedUuid !== "internal") {
      const parent = await lstat(dirname(base));
      if (
        !parent.isDirectory() ||
        parent.uid !== 0 ||
        (parent.mode & 0o022) !== 0 ||
        parent.dev !== (await lstat(root)).dev
      )
        throw Error(storageError);
      const marker = join(dir, "install-folder");
      const mark = randomBytes(16).toString("hex");
      const intent = await readFile(marker, "utf8").catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (!reconnect && !intent) {
        if (await lstat(base).catch(() => undefined)) throw Error("Volumen ocupado por otro proyecto.");
        await writeFile(marker, mark, { flag: "wx", mode: 0o600 });
      }
      if (!reconnect) await mkdir(base, { mode: 0o700, recursive: true });
      const meta = await lstat(base);
      if (
        !meta.isDirectory() ||
        meta.uid !== 0 ||
        meta.mode & 0o022 ||
        meta.dev !== (await lstat(root)).dev
      )
        throw Error(storageError);
      device = meta.dev;
    }
    const mounts: Record<string, unknown> = {};
    for (const { volumes } of services) {
      for (const volume of volumes) {
        if (volume.type === "bind" && volume.read_only && volume.source?.startsWith(source + "/")) {
          if (policy.archive && !(await lstat(volume.source).catch(() => undefined)))
            await mkdir(volume.source, { mode: 0o755 });
          const info = await lstat(volume.source);
          if ((!info.isDirectory() && !info.isFile()) || info.uid !== 0 || info.mode & 0o022)
            throw Error("Origen de solo lectura sin verificar.");
          continue;
        }
        if (device === undefined || volume.type !== "volume" || !volume.source)
          throw Error(
            "Volumen sin autorización · El montaje debe ser administrado o de solo lectura y pertenecer a la revisión.",
          );
        const key = serviceName.parse(volume.source);
        if (Object.hasOwn(mounts, key)) continue;
        const path = join(base, key);
        // Temporary volumes stay with Docker unless a recovered folder already stores them.
        if (
          project?.plan.temporary.includes(key) &&
          (!reconnect || !(await lstat(path).catch(() => undefined)))
        )
          continue;
        if (!reconnect) await mkdir(path, { mode: 0o700, recursive: true });
        const check = await lstat(path);
        if (!check.isDirectory() || check.dev !== device || (!reconnect && (await readdir(path)).length))
          throw Error(storageError);
        const uid = policy.owners[key];
        if (uid) {
          if (!reconnect) await chown(path, uid, uid);
          const owner = await lstat(path);
          if (
            owner.uid !== uid ||
            owner.gid !== uid ||
            !owner.isDirectory() ||
            owner.dev !== device ||
            owner.mode & 0o077
          )
            throw Error(storageError);
        }
        mounts[key] = {
          name: namespace + "-" + key,
          driver: "local",
          driver_opts: { type: "none", o: "bind", device: path },
        };
      }
    }
    const overrides: Record<string, { restart: string; entrypoint?: string[] }> = Object.fromEntries(
      services.map((s) => [s.name, { restart: "no" }]),
    );
    const recoveredDatabase = spec.compose?.postgres ?? project?.plan.postgres;
    if (reconnect && recoveredDatabase) {
      const overrideService = overrides[recoveredDatabase.service];
      if (!overrideService) throw Error(storageError);
      overrideService.entrypoint = [
        "/bin/sh",
        "-ec",
        'test -s "$$PGDATA/PG_VERSION" && test -s "$$PGDATA/global/pg_control" || exit 78; exec docker-entrypoint.sh postgres',
      ];
    }
    await saveAtomic(override, JSON.stringify({ services: overrides, volumes: mounts }));
    await compose(["--profile", "*", "config", "--quiet"]);
    for (const service of builds) {
      await log("Imagen · " + service);
      await compose(["--parallel", "1", "--profile", "*", "build", service]);
    }
  }
  if (operation === "restore-point") {
    if (!project || !assessment || !assessment.database) throw Error(storageError);
    const database = spec.compose?.postgres ?? project.plan.postgres;
    if (!database) throw Error(storageError);
    const url = new URL(spec.values[database.connection] ?? "");
    if (url.hostname !== database.service || !/^\/[a-z][a-z0-9_]{0,62}$/.test(url.pathname))
      throw Error(storageError);
    const service = database.service;
    const owner = (await compose(["exec", "-T", service, "printenv", "POSTGRES_USER"])).trim();
    const others = project.required.filter((n) => n !== service);
    if (others.length) await compose(["stop", "--timeout", "60", ...others]);
    await restorePoint(
      {
        service,
        site: spec.name,
        id: assessment.id,
        database: url.pathname.slice(1),
        user: url.username,
        owner,
        external: root,
      },
      {
        sql: async (name, sql) =>
          (
            await compose([
              "exec",
              "-T",
              service,
              "psql",
              "-X",
              "-qAt",
              "-v",
              "ON_ERROR_STOP=1",
              "-U",
              owner,
              "-d",
              name,
              "-c",
              sql,
            ])
          ).trim(),
        load: async (name, stream) => {
          await verifyDisk(spec.expectedUuid);
          const child = spawn(
            "/usr/bin/docker",
            [
              ...args,
              "exec",
              "-T",
              service,
              "pg_restore",
              "--no-password",
              "--single-transaction",
              "--exit-on-error",
              "-U",
              owner,
              "-d",
              name,
            ],
            {
              cwd: source,
              env: { ...spec.values, PATH: "/usr/bin:/bin", HOME: dir },
              stdio: ["pipe", "ignore", "ignore"],
              timeout: 3600000,
            },
          );
          const closed = new Promise<void>((ok, fail) => {
            child.once("error", fail);
            child.once("close", (code) =>
              code === 0
                ? ok()
                : fail(Error("No se pudo restaurar PostgreSQL en la base de comprobación.")),
            );
          });
          try {
            await Promise.all([closed, pipeline(stream, child.stdin)]);
          } finally {
            if (child.exitCode === null) child.kill();
          }
        },
      },
    );
    return;
  }
  if (project) {
    await compose(["--profile", "*", "config", "--quiet"]);
    if (
      operation === "preflight" ||
      operation === "update" ||
      (operation === "install" && total === 0)
    ) {
      const builds = Object.entries(project.model.services).filter(
        ([name, v]) =>
          (v as { build?: unknown }).build &&
          (project.required.includes(name) || project.tasks.includes(name)),
      );
      for (const [name] of builds) await compose(["--profile", "*", "build", name]);
      if (operation === "preflight") {
        for (const service of [...project.required, ...project.tasks]) {
          const definition = project.model.services[service] as { build?: unknown; image?: string };
          if (definition.image && !definition.build) {
            await log("Descargando imagen · " + service);
            await compose(["--profile", "*", "pull", service]);
          }
        }
      }
    }
    if (operation === "preflight" && !project.plan.migrationCheck) {
      await log("Sin tareas de migración · Comprobación de servicios y montajes completada");
      return;
    }
    if (operation === "preflight") {
      const probe = project.plan.migrationCheck;
      if (!probe || project.tasks.length !== 1 || project.tasks[0] !== probe.task)
        throw Error("Falta una comprobación de migraciones compatible.");
      await log("Comprobando migraciones en la base activa");
      const output = await compose(["run", "-T", "--rm", "--no-deps", probe.task, ...probe.args]);
      if (!assessment) throw Error();
      const count = pendingCount(output);
      if (count > 0 && !project.plan.postgres && !spec.compose?.postgres)
        throw Error("Falta la base PostgreSQL para la comprobación.");
      assessment.database ||= count > 0;
      await log("Migraciones pendientes: " + count);
      return;
    }
    if (
      operation === "install" ||
      reconnect ||
      operation === "update" ||
      operation === "checkpoint" ||
      operation === "migrate"
    ) {
      const database = spec.compose?.postgres ?? project.plan.postgres;
      const connection = database ? new URL(spec.values[database.connection] ?? "") : undefined;
      let dbOwner = "";
      async function databaseInput(script: string) {
        if (!database || !connection) throw Error("Falta configuración de permisos.");
        if (
          !["postgresql:", "postgres:"].includes(connection.protocol) ||
          connection.hostname !== database.service ||
          !/^\/[a-z_][a-z0-9_]{0,62}$/.test(connection.pathname)
        )
          throw Error("El proyecto debe utilizar la base de datos interna.");
        await compose(
          [
            "exec",
            "-T",
            database.service,
            "psql",
            "-X",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            dbOwner,
            "-d",
            connection.pathname.slice(1),
          ],
          script,
        );
      }
      if (database && connection) {
        await compose(["up", "-d", "--wait", "--wait-timeout", "120", database.service]);
        dbOwner = (await compose(["exec", "-T", database.service, "printenv", "POSTGRES_USER"])).trim();
        if (!/^[a-z][a-z_0-9]{0,62}$/.test(dbOwner))
          throw Error("La identidad PostgreSQL no es válida.");
        const user = connection.username;
        const pass = connection.password;
        if (
          !/^[a-z][a-z0-9_]{1,61}$/.test(user) ||
          !/^([a-f0-9]{48,128})$/.test(pass) ||
          user.startsWith("pg_") ||
          user === "postgres" ||
          user === dbOwner
        )
          throw Error("El proyecto requiere una identidad de aplicación sin privilegios.");

        if (operation === "checkpoint") {
          if (
            !assessment ||
            connection.hostname !== database.service ||
            !/^\/[a-z_][a-z0-9_]{0,62}$/.test(connection.pathname)
          )
            throw Error("Configuración PostgreSQL inválida.");
          const name = connection.pathname.slice(1);
          const query = async (statement: string) =>
            (
              await compose([
                "exec",
                "-T",
                database.service,
                "psql",
                "-X",
                "-A",
                "-t",
                "-v",
                "ON_ERROR_STOP=1",
                "-U",
                dbOwner,
                "-d",
                name,
                "-c",
                statement,
              ])
            ).trim();
          const writers = project.required.filter((service) => service !== database.service);
          if (writers.length) await compose(["stop", "--timeout", "60", ...writers]);
          if (
            (await query(
              "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend' AND pid<>pg_backend_pid()",
            )) !== "0"
          )
            throw Error("Quedan conexiones activas. No se ha modificado la base de datos.");
          const bytes = BigInt(await query("SELECT pg_database_size(current_database())"));
          const roles = await query(
            "SELECT json_agg(json_build_object('name',rolname,'login',rolcanlogin,'inherit',rolinherit,'createdb',rolcreatedb,'createrole',rolcreaterole,'superuser',rolsuper)) FROM pg_roles WHERE rolname IN ('" +
              dbOwner +
              "','" +
              user +
              "')",
          );
          if (
            z
              .array(z.object({ name: z.string() }))
              .length(2)
              .parse(JSON.parse(roles)).length !== 2
          )
            throw Error();
          await log(
            "Guardando PostgreSQL en el disco interno · " + bytes.toString() + " bytes de origen",
          );
          const length = await protectDatabase({
            args,
            cwd: source,
            env: { ...spec.values, PATH: "/usr/bin:/bin", HOME: dir },
            site: spec.name,
            id: assessment.id,
            service: database.service,
            owner: dbOwner,
            database: name,
            bytes,
            external: root,
            roles,
          });
          await log("Punto verificado · " + assessment.id + " · " + length + " bytes");
          return;
        }
        if (reconnect) {
          const probe = project.plan.migrationCheck;
          if (!probe || project.tasks.length !== 1 || project.tasks[0] !== probe.task)
            throw Error(storageError);
          const result = await compose(["run", "-T", "--rm", "--no-deps", probe.task, ...probe.args]);
          if (pendingCount(result) > 0)
            throw Error(
              "Revisión con migraciones pendientes. Recupera con el mismo código antes de actualizar.",
            );
        }
        if (operation === "install")
          await databaseInput(
            "DO $setup$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='" +
              user +
              "') THEN CREATE ROLE " +
              user +
              " LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '" +
              pass +
              "'; END IF; END $setup$;\n",
          );
      }
      if (!reconnect)
        for (const task of project.tasks) {
          await log("Tarea · " + task);
          await compose(["run", "-T", "--rm", "--no-deps", task]);
        }
      if (database && !reconnect) {
        const sql = join(source, database.permissions);
        const info = await lstat(sql);
        if (!info.isFile() || info.size > 300000 || info.uid !== 0)
          throw Error("Revisión sin proteger.");
        await databaseInput(await readFile(sql, "utf8"));
      }
      for (const hook of spec.compose?.prepare ?? project.plan.prepare ?? []) {
        await log("Preparación inicial · " + hook.service);
        if (operation === "install")
          await compose(["run", "-T", "--rm", "--no-deps", hook.service, ...hook.args]);
      }
    }
    if (operation === "migrate") {
      if (!assessment?.beforeWriters) throw Error(storageError);
      await assessment.beforeWriters();
    }
    await compose(["up", "-d", "--wait", "--wait-timeout", "180", "--no-build", ...project.required]);
    for (const service of project.required) {
      const ids = (await compose(["ps", "--quiet", service])).trim().split(/\s+/).filter(Boolean);
      if (!ids.length) throw Error("Servicio ausente · " + service);
      for (const id of ids) {
        if (!/^[a-f0-9]{12,64}$/.test(id)) throw Error("Contenedor inválido");
        const check = await execute("/usr/bin/docker", [
          "inspect",
          "--format",
          "{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{end}}",
          id,
        ]);
        if (!/^true( healthy)?$/.test(check.stdout.trim()))
          throw Error("Servicio sin disponibilidad · " + service);
      }
    }
    if (operation === "install" || reconnect)
      await saveAtomic(join(dir, "initialized"), spec.source.commit);
    return;
  }
  await compose(["up", "-d", "--wait", "--wait-timeout", "180", "--no-build"]);
}
export async function stageSource(commit: string, archive: Buffer, metadata: unknown) {
  const revision = repositorySource.shape.commit.parse(commit);
  const { repository, file, digest, uuid } = z
    .strictObject({
      repository: repositorySource.shape.repository,
      file: repositorySource.shape.file,
      digest: z.string().regex(/^[a-f0-9]{64}$/),
      uuid: z.string().uuid().or(z.literal("internal")),
    })
    .parse(metadata);
  await verifyDisk(uuid);
  const base = internalSources;
  await mkdir(base, { recursive: true, mode: 0o700 });
  const info = await lstat(base);
  if (info.dev !== (await lstat("/")).dev) throw Error(storageError);
  if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022) throw Error(storageError);
  const marker = JSON.stringify([repository, file, digest]);
  const dir = join(base, revision + "-" + digest);
  if ((await readFile(join(dir, "verified"), "utf8").catch(() => "")) === marker) return;
  const tmp = join(base, "stage-" + randomBytes(12).toString("hex"));
  await mkdir(tmp, { mode: 0o700 });
  const source = join(tmp, "source");
  await mkdir(source, { mode: 0o755 });
  const archivePath = join(tmp, "archive.tar.gz");
  await writeFile(archivePath, archive, { flag: "wx", mode: 0o600 });
  const { stdout } = await execute("/usr/bin/tar", ["--numeric-owner", "-tvzf", archivePath], {
    maxBuffer: 2097152,
    timeout: 30000,
  });
  const files = stdout.trimEnd().split("\n");
  if (
    files.some((l) => !/^[-d]/.test(l)) ||
    files.reduce((t, line) => t + Number(line.split(/\s+/)[2]), 0) > 300 * 1024 * 1024
  )
    throw Error("Archivo no permitido.");
  await execute(
    "/usr/bin/tar",
    [
      "--no-same-owner",
      "--no-same-permissions",
      "--strip-components=1",
      "-xzf",
      archivePath,
      "-C",
      source,
    ],
    { timeout: 60000 },
  );
  await execute("/usr/bin/find", [source, "-type", "d", "-exec", "chmod", "755", "{}", "+"]);
  await execute("/usr/bin/find", [source, "-type", "f", "-exec", "chmod", "u=rwX,go=rX", "{}", "+"]);
  if (analyzeProject(await readFile(join(source, file), "utf8")).digest !== digest)
    throw Error("Cambió el documento aprobado.");
  await verifyDisk(uuid);
  await writeFile(join(tmp, "verified"), marker, { flag: "wx" });
  await unlink(archivePath);
  await rename(tmp, dir);
}
async function inspectNativeComposeBeforeSave(
  spec: Spec,
  project: ReturnType<typeof selectedProject>,
  dir: string,
) {
  for (const variable of project.variables)
    if (variable.required && !variable.input?.automatic && !spec.values[variable.name]?.trim())
      throw Error("Falta la variable " + variable.name);
  await verifyDisk(spec.expectedUuid);
  const store = await sourceStore(spec.source.commit + "-" + spec.digest);
  const file = join(store, spec.source.commit + "-" + spec.digest, "source", spec.source.file);
  if (!dir || !file.startsWith(store + "/")) throw Error(storageError);
}
export async function saveProject(dir: string, spec: Spec, reconnect = false) {
  if (!spec.digest) throw Error("Falta aprobación gráfica.");
  const records = await readdir(dirname(dir));
  const reserved = new Set<number>();
  for (const name of records.filter((n) => deploymentName.safeParse(n).success)) {
    const state = JSON.parse(
      await readFile(join(dirname(dir), name, "state.json"), "utf8").catch(() => "{}"),
    );
    if (state.native?.port) reserved.add(state.native.port);
  }
  const busy = (await execute("/usr/bin/docker", ["ps", "--format", "{{.Ports}}"])).stdout;
  for (const match of busy.matchAll(/:(\d+)->/g)) reserved.add(Number(match[1]));
  for (const line of (await readFile("/proc/net/tcp", "utf8")).split("\n"))
    if (line.trim().split(/\s+/)[3] === "0A")
      reserved.add(parseInt(line.trim().split(/\s+/)[1]?.split(":")[1] ?? "", 16));
  for (let port = 20000; port < 50000; port++)
    if (!reserved.has(port)) {
      spec.upstream = port;
      break;
    }
  if (!spec.upstream) throw Error("El puerto HTTPS no está disponible.");
  const { policy, project } = await verify(spec);
  if (!project) throw Error("Falta el proyecto aprobado.");
  policy.generated = Array.from(
    new Set([...project.variables.map((v) => v.name), ...Object.keys(spec.values)]),
  );
  if (policy.port) {
    const others = await (await import("node:fs/promises")).readdir(join(dir, ".."));
    for (const id of others.filter((n) => deploymentName.safeParse(n).success && n !== spec.name)) {
      const record = await readFile(join(dir, "..", id, "state.json"), "utf8").catch(() => undefined);
      if (!record) continue;
      const item = JSON.parse(record);
      if (item.native?.port === policy.port && item.status !== "retired")
        throw Error("El puerto HTTPS está reservado por otro despliegue.");
    }
  }
  if (reconnect) {
    const target = spec.compose?.postgres ?? project.plan.postgres;
    if (spec.expectedUuid === "internal" || !target || !project.plan.migrationCheck)
      throw Error(storageError);
    const observed = await inspectPersistedSite(spec.expectedUuid, spec.folder);
    checkExistingData(
      observed,
      keptMounts(
        project,
        observed.volumes.map((v) => v.key),
      ),
      target.service,
      project.model.services[target.service],
      policy.owners,
    );
    if (project.variables.some((v) => (v.required || v.input?.automatic) && !spec.values[v.name]))
      throw Error("La copia no tiene las variables necesarias.");
  }
  const allowed = new Set(project.variables.map((v) => v.name));
  const values: Record<string, string> = { ...policy.defaults };
  for (const [key, value] of Object.entries(spec.values)) {
    if (value.includes("@secret:") || !allowed.has(key)) throw Error("Variable sin autorización.");
    if (value) values[key] = value;
  }
  if (spec.hostname && !project.web) throw Error("Falta entrada HTTPS.");
  if (Object.keys(inputIssues(project.variables, values, false)).length)
    throw Error("Variables no válidas.");
  if (!reconnect)
    installInputs(
      project.variables,
      project.model,
      { ...project.plan, origins: project.origins },
      values,
      spec.hostname,
    );
  spec.values = runtimeValues.parse(values);
  spec.compose = { ...spec.compose, origins: project.origins };
  await inspectNativeComposeBeforeSave(spec, project, dir);
  await mkdir(dir, { mode: 0o700 });
  if (reconnect)
    await writeFile(join(dir, "reuse-only"), spec.expectedUuid, { flag: "wx", mode: 0o600 });
  await writeFile(join(dir, "project.json"), JSON.stringify(spec), { flag: "wx", mode: 0o600 });
  return policy;
}
async function atomicSpec(dir: string, spec: Spec) {
  await saveAtomic(join(dir, "project.json"), JSON.stringify(spec));
}
export function checkUpgradeTasks(tasks: string[], probe?: string) {
  if (!tasks.length && !probe) return;
  if (!probe || tasks.length !== 1 || tasks[0] !== probe)
    throw Error(
      "La actualización requiere identificar las migraciones de las tareas previas en el contrato. La aplicación sigue activa.",
    );
}
export class RecoveredUpgrade extends Error {}
export async function upgradeProject(
  dir: string,
  next: Spec,
  report: (message: string) => Promise<void>,
) {
  const current = nativeRequest.parse(JSON.parse(await readFile(join(dir, "project.json"), "utf8")));
  if (
    !next.digest ||
    current.source.commit !== next.replaceCommit ||
    current.expectedUuid !== next.expectedUuid ||
    current.source.repository !== next.source.repository ||
    current.folder !== next.folder ||
    current.name !== next.name
  )
    throw Error("Revisión sin proteger.");
  const old = await verify(current, dir);
  const candidate: Spec = {
    ...next,
    compose: { ...current.compose, ...next.compose },
    upstream:
      current.upstream ?? (old.policy.port ? (await webRoute(old.policy.port))?.upstream : undefined),
    values: {
      ...current.values,
      ...Object.fromEntries(Object.entries(next.values).filter(([, v]) => v)),
    },
  };
  const { policy, project } = await verify(candidate);
  if (!project || Boolean(project.web) !== Boolean(old.project?.web ?? old.policy.port))
    throw Error("El proyecto cambió la entrada HTTPS.");
  if (
    !project.variables.every(
      (v) =>
        !v.input?.automatic || !next.values[v.name] || next.values[v.name] === current.values[v.name],
    )
  )
    throw Error("Conserva las variables administradas de la instalación.");
  const generated = upgradeInputs(project.variables, candidate.values);
  if (generated.length) await report("Variables automáticas nuevas · " + generated.join(", "));
  for (const v of project.variables)
    if (v.required && !candidate.values[v.name])
      throw Error("Falta autorización para la variable " + v.name);

  candidate.compose = { ...candidate.compose, origins: project.origins };
  if (project.origins) {
    const keys = new Set((candidate.values[project.origins] ?? "").split(",").filter(Boolean));
    for (const entry of await installedDomains())
      if (entry.project === current.name) keys.add("https://" + entry.host);
    candidate.values[project.origins] = [...keys].join(",");
  }
  if (project.web && !candidate.upstream) throw Error("La entrada HTTPS anterior no es verificable.");
  const existing = JSON.parse(await readFile(join(dir, "persistent.json"), "utf8"));
  const priorKeys = Object.keys(existing.volumes).sort();
  const requested = [...new Set(keptMounts(project, priorKeys).map((m) => m.source))].sort();
  if (JSON.stringify(priorKeys) !== JSON.stringify(requested))
    throw Error("Volumen incompatible con la revisión instalada.");
  await report("Protegiendo revisión anterior · Comprobando imágenes y montaje");
  await report(
    "Revisión anterior · " +
      current.source.commit.slice(0, 12) +
      " · Candidata · " +
      next.source.commit.slice(0, 12),
  );
  checkUpgradeTasks(project.tasks, project.plan.migrationCheck?.task);
  if (
    JSON.stringify(old.project && keptMounts(old.project, priorKeys)) !==
    JSON.stringify(keptMounts(project, priorKeys))
  )
    throw Error("Volumen incompatible. Revisa las rutas y los destinos antes de actualizar.");
  let permissionsChanged = false;
  if (
    current.compose?.postgres ||
    old.project?.plan.postgres ||
    candidate.compose?.postgres ||
    project.plan.postgres
  ) {
    const installed = current.compose?.postgres ?? old.project?.plan.postgres;
    const target = candidate.compose?.postgres ?? project.plan.postgres;
    if (
      !installed ||
      !target ||
      installed.service !== target.service ||
      installed.connection !== target.connection ||
      current.values[installed.connection] !== candidate.values[target.connection] ||
      JSON.stringify(old.project?.model.services[installed.service]) !==
        JSON.stringify(project.model.services[target.service])
    )
      throw Error("El servicio PostgreSQL requiere una revisión de compatibilidad.");
    const grants = async (source: string, file: string) => {
      const path = join(source, file);
      const info = await lstat(path);
      if (!info.isFile() || info.uid !== 0 || info.size > 300000) throw Error(storageError);
      return readFile(path);
    };
    permissionsChanged = !(await grants(old.source, installed.permissions)).equals(
      await grants((await verify(candidate)).source, target.permissions),
    );
  }
  const job = await beginRevision(dir, current);
  const assessment = { id: job.id, database: permissionsChanged };
  try {
    await projectOperation(dir, "preflight", report, candidate, assessment);
    if (assessment.database && candidate.expectedUuid === "internal")
      throw Error("Falta almacenamiento persistente para proteger PostgreSQL.");
    if (assessment.database) {
      await report("PostgreSQL requiere protección · Pausando aplicaciones y procesos de escritura");
      await projectOperation(dir, "checkpoint", report, candidate, assessment);
    } else {
      await report("Sin migraciones ni cambios de permisos · Se conservan la base y los originales");
    }
    await report("Aplicando revisión · " + next.source.commit.slice(0, 12));
    job.protectedDatabase = assessment.database;
    await markRevision(dir, job, "replace");
    await atomicSpec(dir, candidate);
    await projectOperation(dir, assessment.database ? "migrate" : "switch", report, undefined, {
      ...assessment,
      beforeWriters: () => markRevision(dir, job, "writable"),
    });
    await rename(join(dir, "pinned.json"), join(dir, "pin-" + job.id + ".used")).catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    await markRevision(dir, job, "complete");
    return { ...policy, port: current.digest ? policy.port : old.policy.port };
  } catch (error) {
    await report(
      "Fallo · " +
        (error instanceof Error &&
        /^(Se requiere un punto|Falta una comprobaci|El proyecto debe utilizar|Quedan conexiones activas|No hay espacio suficiente|No se pudo verificar el punto)/.test(
          error.message,
        )
          ? error.message.split("\n")[0]?.slice(0, 170)
          : "Consulta las etapas y los servicios anteriores"),
    ).catch(() => undefined);
    await recoverUpgrade(dir, report);
    await report("Recuperación completada · " + current.source.commit.slice(0, 12)).catch(
      () => undefined,
    );
    throw new RecoveredUpgrade(
      assessment.database
        ? "Se recuperaron el esquema, los permisos y el software anteriores tras el fallo de actualización."
        : "El proyecto no superó la actualización. Se recuperó el software anterior.",
      { cause: error },
    );
  }
}
export async function recoverUpgrade(dir: string, report: (message: string) => Promise<void>) {
  return restoreRevision(
    dir,
    async (op) => {
      if (op === "restore")
        await saveAtomic(
          join(dir, "pinned.json"),
          await readFile(join(dir, "rollback-images.json"), "utf8"),
        );
      await projectOperation(dir, op, report);
    },
    report,
    (id) => projectOperation(dir, "restore-point", report, undefined, { id, database: true }),
  );
}
async function allocateNetwork() {
  const docker = (args: string[]) => execute("/usr/bin/docker", args, { timeout: 15000 });
  const ids = (await docker(["network", "ls", "-q"])).stdout.trim().split(/\s+/).filter(Boolean);
  const used: string[] = [];
  for (const id of ids) {
    const blocks = await docker([
      "network",
      "inspect",
      "--format",
      "{{range .IPAM.Config}}{{println .Subnet}}{{end}}",
      id,
    ]);
    used.push(...blocks.stdout.trim().split(/\s+/));
  }
  const prefix = (ip: string) => ip.split(".").reduce((n, v) => (n << 8) | Number(v), 0) >>> 0;
  const offset = randomBytes(2).readUInt16BE() % 4096;
  for (let n = 0; n < 4096; n++) {
    const k = (offset + n) % 4096;
    const network =
      "172." + (28 + Math.floor(k / 2048)) + "." + (Math.floor(k / 8) % 256) + "." + (k % 8) * 32;
    if (
      !used.some((v) => {
        const [ip, bits] = v.split("/");
        if (!ip?.includes(".") || !bits) return false;
        const mask = 0xffffffff << (32 - Math.min(27, Number(bits)));
        return (prefix(ip) & mask) === (prefix(network) & mask);
      })
    )
      return network;
  }
  throw Error("No hay una red privada disponible.");
}
export async function expectedServices(dir: string) {
  const spec = nativeRequest.parse(JSON.parse(await readFile(join(dir, "project.json"), "utf8")));
  const { project, policy, source } = await verify(spec, dir);
  if (project) return project.required;
  const services = await inspectNativeCompose(
    dirname(join(source, spec.source.file)),
    join(source, spec.source.file),
    spec.values,
  );
  return services
    .filter(
      (s) =>
        s.name !== policy.migration &&
        (!s.profiles.length || s.profiles.some((profile) => policy.profiles.includes(profile))),
    )
    .map((s) => s.name);
}
export function servicesReady(keys: string[], active: string[]) {
  return (
    keys.length > 0 &&
    keys.every((key) => {
      const rows = active.filter((row) => row.startsWith(key + " "));
      return (
        rows.length > 0 &&
        rows.every(
          (row) =>
            /^Up(?:\s|$)/.test(row.slice(key.length + 1)) &&
            !/starting|unhealthy|restarting|paused/i.test(row),
        )
      );
    })
  );
}
export async function runtimeHealthy(dir: string, active: string[]) {
  return servicesReady(await expectedServices(dir), active);
}
