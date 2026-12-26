import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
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
export async function approvedProject(source: z.infer<typeof repositorySource>) {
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
  confirmed: z.literal(true),
});
type Spec = z.infer<typeof nativeRequest>;
const root = "/mnt/private-storage";
async function verify(spec: Spec) {
  const disk = await checkWriteAccess();
  if (disk.uuid !== spec.expectedUuid) throw Error(storageError);
  const revision = join(root, ".projects", spec.source.commit);
  for (const dir of [join(root, ".projects"), revision, join(revision, "source")]) {
    const info = await lstat(dir);
    if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
      throw Error("Revisión sin proteger.");
  }
  const policy = await approvedProject(spec.source);
  if (!policy) throw Error("Falta aprobación.");
  if (
    policy.repository !== spec.source.repository ||
    policy.file !== spec.source.file ||
    policy.name !== spec.name
  )
    throw Error("Falta autorización para esta revisión y proyecto.");
  return { policy, source: join(revision, "source") };
}
export async function projectOperation(
  dir: string,
  operation: z.infer<typeof lifecycle>["operation"] | "install",
) {
  const spec = nativeRequest.parse(JSON.parse(await readFile(join(dir, "project.json"), "utf8")));
  const { policy, source } = await verify(spec);
  const override = join(dir, "persistent.json");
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
  for (const profile of policy.profiles) args.push("--profile", profile);
  async function compose(command: string[], input?: string) {
    await verify(spec);
    const child = execute("/usr/bin/docker", [...args, ...command], {
      cwd: source,
      env: { PATH: "/usr/bin:/bin", ...spec.values, COMPOSE_PARALLEL_LIMIT: "1" },
      timeout: 3600000,
      maxBuffer: 4194304,
    });
    child.child.stdin?.on("error", () => {}).end(input);
    return (await child).stdout;
  }
  if (operation === "stop" || operation === "retire") {
    await compose(["stop"]);
    return;
  }
  if (operation === "restart") await compose(["stop"]);
  if (operation === "install") {
    const existing = await execute("/usr/bin/docker", [
      "volume",
      "ls",
      "--filter",
      "label=com.docker.compose.project=ps-" + spec.name,
      "--quiet",
    ]);
    if (existing.stdout.trim()) throw Error("El proyecto ya tiene volúmenes.");

    const services = await inspectNativeCompose(source, spec.source.file, spec.values);
    const builds = services.filter((s) => s.build).map((s) => s.name);
    if (builds.length) await compose(["--parallel", "1", "--profile", "*", "build", ...builds]);
    const base = join(root, "deployments", spec.folder);
    await mkdir(base, { mode: 0o700 });
    const mounts: Record<string, unknown> = {};
    for (const { volumes } of services) {
      for (const volume of volumes) {
        if (volume.type === "bind" && volume.read_only && volume.source?.startsWith(source + "/")) {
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
        mounts[key] = { driver: "local", driver_opts: { type: "none", o: "bind", device: path } };
      }
    }
    const overrides = Object.fromEntries(services.map((s) => [s.name, { restart: "no" }]));
    await writeFile(override, JSON.stringify({ services: overrides, volumes: mounts }), {
      flag: "wx",
      mode: 0o600,
    });
    await compose(["--profile", "*", "config", "--quiet"]);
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
export async function saveProject(dir: string, spec: Spec) {
  const { policy } = await verify(spec);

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
      return secrets.get(label) as string;
    });
  }
  spec.values = runtimeValues.parse(values);
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, "project.json"), JSON.stringify(spec), { flag: "wx", mode: 0o600 });
  return policy;
}
