import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chown, lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
  deploymentName,
  type lifecycle,
  repositorySource,
  runtimeValues,
  serviceName,
} from "./contracts.js";
import { checkWriteAccess, storageError } from "./mounts.js";
import { inspectNativeCompose } from "./native-compose.js";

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
export async function approvedProject(source: z.infer<typeof repositorySource>, instance?: string) {
  if (instance) {
    const pinned = await readFile(
      join(
        "/etc/private-server/projects",
        source.commit + "-" + deploymentName.parse(instance) + ".json",
      ),
      "utf8",
    ).catch(() => undefined);
    if (pinned) {
      const p = approval.parse(JSON.parse(pinned));
      if (p.repository === source.repository && p.file === source.file && p.name === instance) return p;
    }
  }
  const path = join("/etc/private-server/projects", source.commit + ".json");
  const data = await readFile(path, "utf8").catch(() => undefined);
  if (!data) return;
  const policy = approval.parse(JSON.parse(data));
  if (policy.repository === source.repository && policy.file === source.file) return policy;
}
export const nativeRequest = z.strictObject({
  name: deploymentName,
  source: repositorySource,
  folder: deploymentName,
  expectedUuid: z.string().uuid(),
  values: runtimeValues,
  replaceCommit: repositorySource.shape.commit.optional(),
  confirmed: z.literal(true),
});
type Spec = z.infer<typeof nativeRequest>;
const root = "/mnt/private-storage";
async function verify(spec: Spec) {
  const disk = await checkWriteAccess();
  if (disk.uuid !== spec.expectedUuid) throw Error(storageError);
  const approved = await approvedProject(spec.source, spec.name);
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
  const policy = await approvedProject(spec.source, spec.name);
  if (!policy) throw Error("Falta aprobación.");
  if (policy.repository !== spec.source.repository || policy.file !== spec.source.file)
    throw Error("Falta autorización para esta revisión y proyecto.");
  return { policy, source: join(revision, "source") };
}
export async function projectOperation(
  dir: string,
  operation: z.infer<typeof lifecycle>["operation"] | "install",
  report: (
    message: string,
    progress?: { done: number; total: number },
  ) => Promise<void> = async () => {},
) {
  const spec = nativeRequest.parse(JSON.parse(await readFile(join(dir, "project.json"), "utf8")));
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
  if (operation === "retire" || operation === "install") {
    const label = "label=com.docker.compose.project=ps-" + spec.name;
    const existing = await execute("/usr/bin/docker", ["ps", "--all", "--quiet", "--filter", label]);
    if (operation === "retire" && !existing.stdout.trim()) {
      await report("Sin contenedores vinculados. Se conservan las carpetas y los volúmenes.");
      return;
    }
    if (operation === "install" && existing.stdout.trim())
      throw Error("Hay contenedores anteriores. Revisa el nombre del proyecto.");
  }
  const { policy, source } = await verify(spec);

  const args = [
    "compose",
    "--project-name",
    "ps-" + spec.name,
    "--env-file",
    "/dev/null",
    "-f",
    spec.source.file,
    "-f",
    override,
  ];
  if (policy.serviceEnvironment) {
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
    await verify(spec);
    const stage = command.includes("build")
      ? "Compilando imágenes"
      : command[0] === "run"
        ? "Preparando el servicio " + serviceName.parse(command[4])
        : command[0] === "exec"
          ? "Configurando permisos de la base de datos"
          : command[0] === "up"
            ? "Arrancando servicios y verificando salud"
            : command[0] === "down"
              ? "Retirando contenedores y redes"
              : command[0] === "stop"
                ? "Deteniendo los servicios"
                : "Validando Docker Compose";
    await log(stage);
    const child = execute("/usr/bin/docker", [...args, ...command], {
      cwd: source,
      env: { PATH: "/usr/bin:/bin", HOME: dir, ...spec.values, COMPOSE_PARALLEL_LIMIT: "1" },
      timeout: 3600000,
      maxBuffer: 4194304,
    });
    // Never persist raw image output: steps often include build arguments and expanded values.
    let updates = Promise.resolve();
    let lastAt = 0;
    if (command.includes("build")) {
      const service = serviceName.parse(command.at(-1));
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
      await log(stage + " · " + reason);
      throw err;
    });
    await updates;
    doneCount++;
    await log(stage + " · correcto");
    return done.stdout;
  }
  if (operation === "retire") {
    await compose(["down", "--timeout", "30"]);
    return;
  }

  if (operation !== "install") {
    const metadata = JSON.parse(await readFile(override, "utf8"));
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
      const mount = await execute("/usr/bin/docker", [
        "volume",
        "inspect",
        "--format",
        "{{.Options.device}}",
        z.object({ name: z.string().regex(/^ps-[a-z0-9_-]+$/) }).safeParse(v).success
          ? String((v as { name: string }).name)
          : "ps-" + spec.name + "_" + name,
      ]);
      if (mount.stdout.trim() !== path) throw Error(storageError);
    }
  }
  if (operation === "update") {
    const services = await inspectNativeCompose(source, spec.source.file, spec.values);
    // The pinned revision already owns these images. Rebuild only missing artifacts.
    const active = services
      .filter(
        (s) => s.build && (!s.profiles.length || s.profiles.some((p) => policy.profiles.includes(p))),
      )
      .map((s) => s.name);
    if (!active.length) throw Error("La revisión no contiene servicios activos para recompilar.");
    await compose([
      "up",
      "-d",
      "--wait",
      "--wait-timeout",
      "240",
      "--no-deps",
      "--force-recreate",
      ...active,
    ]);
    return;
  }
  if (operation === "restart") await compose(["stop"]);
  if (operation === "install") {
    await report("Preparando una carpeta independiente en el volumen registrado");
    const namespace = "ps-" + spec.name + "-" + randomBytes(8).toString("hex");

    const services = await inspectNativeCompose(source, spec.source.file, spec.values);
    const builds = services.filter((s) => s.build).map((s) => s.name);

    total =
      2 +
      builds.length +
      Number(Boolean(policy.init)) +
      (policy.database ? 1 + 2 * Number(Boolean(policy.grants)) + Number(Boolean(policy.migration)) : 0);
    await log("Almacenamiento verificado · preparados " + services.length + " servicios");
    const base = join(root, "deployments", spec.folder);
    await mkdir(base, { mode: 0o700 });
    const mounts: Record<string, unknown> = {};
    for (const { volumes } of services) {
      for (const volume of volumes) {
        if (volume.type === "bind" && volume.read_only && volume.source?.startsWith(source + "/")) {
          if (policy.archive && !(await lstat(volume.source).catch(() => undefined)))
            await mkdir(volume.source, { mode: 0o755 });
          const info = await lstat(volume.source);
          if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
            throw Error("Origen de solo lectura sin verificar.");
          continue;
        }
        if (volume.type !== "volume" || !volume.source) throw Error("Volumen sin autorización.");
        const key = serviceName.parse(volume.source);
        if (Object.hasOwn(mounts, key)) continue;
        const path = join(base, key);
        await mkdir(path, { mode: 0o700 });
        const uid = policy.owners[key];
        if (uid) await chown(path, uid, uid);
        mounts[key] = {
          name: namespace + "-" + key,
          driver: "local",
          driver_opts: { type: "none", o: "bind", device: path },
        };
      }
    }
    const overrides = Object.fromEntries(services.map((s) => [s.name, { restart: "no" }]));
    await writeFile(override, JSON.stringify({ services: overrides, volumes: mounts }), {
      flag: "wx",
      mode: 0o600,
    });
    await compose(["--profile", "*", "config", "--quiet"]);
    for (const service of builds) {
      await log("Imagen · " + service);
      await compose(["--parallel", "1", "--profile", "*", "build", "--no-cache", service]);
    }
    if (policy.database) {
      const db = policy.database;
      await compose(["up", "-d", "--wait", db]);
      const sql = [
        "exec",
        "-T",
        db,
        "psql",
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        spec.values.POSTGRES_USER || "postgres",
        "-d",
        spec.values.POSTGRES_DB || "postgres",
      ];
      if (policy.grants) {
        const url = new URL(spec.values.PROD_DATABASE_URL ?? "");
        const role = url.username;
        if (!/^[a-z][a-z0-9_]+$/.test(role) || !/^[a-f0-9]{48,128}$/.test(url.password))
          throw Error("Credenciales de aplicación inválidas.");
        await compose(sql, "CREATE ROLE " + role + " LOGIN PASSWORD '" + url.password + "';\n");
      }
      if (policy.migration) await compose(["run", "-T", "--rm", "--no-deps", policy.migration]);
      if (policy.grants) await compose(sql, await readFile(join(source, policy.grants), "utf8"));
    }
    if (policy.init)
      await compose(["run", "-T", "--rm", "--no-deps", policy.init.service, ...policy.init.args]);
  }
  await compose(["up", "-d", "--wait", "--wait-timeout", "180", "--no-build"]);
}
export async function stageSource(commit: string, archive: Buffer) {
  const revision = repositorySource.shape.commit.parse(commit);
  const policy = approval.parse(
    JSON.parse(await readFile(join("/etc/private-server/projects", revision + ".json"), "utf8")),
  );
  if (!policy.archive || createHash("sha256").update(archive).digest("hex") !== policy.archive)
    throw Error("La descarga no coincide con la revisión aprobada.");
  const disk = await checkWriteAccess();
  const base = join(root, ".projects");
  const info = await lstat(base);
  if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022) throw Error(storageError);
  const dir = join(base, revision + "-" + policy.name);
  if ((await readFile(join(dir, "verified"), "utf8").catch(() => "")) === policy.archive) return;
  await mkdir(dir, { mode: 0o700 });
  const source = join(dir, "source");
  await mkdir(source, { mode: 0o755 });
  const file = join(dir, "archive.tar.gz");
  await writeFile(file, archive, { flag: "wx", mode: 0o600 });
  await execute("/usr/bin/tar", [
    "--no-same-owner",
    "--no-same-permissions",
    "--strip-components=1",
    "-xzf",
    file,
    "-C",
    source,
  ]);
  await execute("/usr/bin/find", [source, "-type", "d", "-exec", "chmod", "755", "{}", "+"]);
  await execute("/usr/bin/find", [source, "-type", "f", "-exec", "chmod", "644", "{}", "+"]);
  const def = join(source, policy.file);
  const document = await readFile(def, "utf8");
  const subnets = Array.from(new Set(document.match(/\b172\.\d+\.\d+(?=\.\d+\/24)/g) ?? []));
  let rendered = document;
  for (const [index, network] of subnets.entries()) {
    rendered = rendered.replaceAll(network + ".", "172.29." + (120 + policy.subnetOffset + index) + ".");
  }
  await writeFile(def, rendered);
  if ((await checkWriteAccess()).uuid !== disk.uuid) throw Error(storageError);
  await writeFile(join(dir, "verified"), policy.archive, { flag: "wx" });
}
export async function saveProject(dir: string, spec: Spec) {
  const { policy } = await verify(spec);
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
  const allowed = new Set(policy.generated);
  const values: Record<string, string> = { ...policy.defaults };
  for (const [key, value] of Object.entries(spec.values)) {
    if (value.includes("@secret:") || !allowed.has(key)) throw Error("Variable sin autorización.");
    if (value) values[key] = value;
  }
  const secrets = new Map<string, string>();
  for (const [key, val] of Object.entries(values)) {
    values[key] = val.replace(/@secret:([a-z0-9_]+)@/g, (_, label: string) => {
      if (!secrets.has(label)) secrets.set(label, randomBytes(32).toString("hex"));
      const provided = Object.entries(policy.defaults).find(
        ([key, template]) => template === "@secret:" + label + "@" && spec.values[key],
      );
      if (provided) return encodeURIComponent(spec.values[provided[0]] as string);
      return secrets.get(label) as string;
    });
  }
  spec.values = runtimeValues.parse(values);
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, "project.json"), JSON.stringify(spec), { flag: "wx", mode: 0o600 });
  return policy;
}
