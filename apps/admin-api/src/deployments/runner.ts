import { execFile } from "node:child_process";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import express, { type ErrorRequestHandler } from "express";
import { z } from "zod";
import { diskQuery, inspectDisk } from "../disk-center.js";
import { readSmartReport } from "../disk-inventory.js";
import { blockMessages, type TrashProgress, trashOp, trashRequest } from "../disk-trash.js";
import {
  deploymentRefs,
  dockerSnapshot,
  expandSelection,
  freeBytes,
  planDockerCleanup,
  removeDockerItem,
} from "../docker-cleanup.js";
import {
  browseVolume,
  discoverImportVolumes,
  diskPath,
  importProfiles,
  importsRoot,
  importTarget,
  inspectVolume,
  openFilesOn,
  volumeUuid,
} from "../local-imports.js";
import { type ActiveOperation, blockingLabels, createTracker, tracked } from "../operations.js";
import { evaluatePower, type PowerAction, powerBlockers, powerCommand, powerDelayMs } from "../power.js";
import {
  cleanResiduals,
  purgeRetired,
  residualName,
  residuals,
  retiredPlan,
} from "../retired-cleanup.js";
import { cleanArchives, inspectRevisions, platformSpace, revisionRoot } from "../revision-space.js";
import { inspectExternalStorage } from "../storage.js";
import { policySelection, policyStore, retentionPolicy } from "../storage-policy.js";
import { systemInventory } from "../system-inventory.js";
import { blockReason, MeasureLimit, TrashBlock } from "../trash-tree.js";
import { updateInProgress } from "../updates/contract.js";
import {
  type DataPlan,
  dataPlan,
  deploymentName,
  lifecycle,
  type NewDeployment,
  newDeployment,
  repositorySource,
  runtimeKey,
  runtimeValues,
  service,
  serviceName,
} from "./contracts.js";
import {
  adjustOrigins,
  auditDomain,
  certificateAuthority,
  describe,
  domainHistory,
  installedDomains,
  issueDomain,
  publishDomain,
  recoverDomains,
  removeDomain,
  sitePolicy,
  suspendDomains,
} from "./domains.js";
import { checkWriteAccess, ensureData, storageError, volumeOptions } from "./mounts.js";
import {
  changedSettings,
  expectedServices,
  installedSettings,
  nativeRequest,
  projectOperation,
  RecoveredUpgrade,
  recoverUpgrade,
  runtimeHealthy,
  saveProject,
  servicesReady,
  stageSource,
  upgradeProject,
} from "./project.js";
import { recoveryActive, registerRecovery } from "./recovery-routes.js";

const exec = promisify(execFile);
const state = "/srv/private-server/testing/executor";
const socket = "/run/private-server-executor/control.sock";
const imageAllowlist = new Set(
  (
    process.env.PRIVATE_SERVER_TEST_IMAGES ??
    "docker.io/nginxinc/nginx-unprivileged,docker.io/library/busybox"
  )
    .split(",")
    .map((item) => item.trim()),
);
const digest = z.string().regex(/^[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/);
const storedSchema = z.strictObject({
  name: deploymentName,
  created: z.string(),
  status: z.enum(["installing", "running", "stopped", "failed", "interrupted", "retired", "degraded"]),
  native: z
    .object({
      folder: deploymentName,
      uuid: z.string().uuid().or(z.literal("internal")),
      port: z.number().optional(),
    })
    .optional(),
  sources: z.array(service).optional(),
  source: repositorySource.optional(),
  data: dataPlan.optional(),
  images: z.record(serviceName, digest),
  operation: z.string(),
  history: z
    .array(z.object({ at: z.string(), operation: z.string(), status: z.string() }))
    .max(25)
    .optional(),
  durationMs: z.number().nullable(),
});
type Deployment = z.infer<typeof storedSchema>;
class RestoredSettings extends Error {}
const working = new Set<string>();
const tracker = createTracker();
async function reportEvent(name: string, message: string, progress?: { done: number; total: number }) {
  const rows = await readFile(join(directory(name), "events.json"), "utf8")
    .then((s) =>
      z
        .array(
          z.object({
            time: z.string(),
            message: z.string(),
            progress: z.object({ done: z.number(), total: z.number() }).optional(),
          }),
        )
        .parse(JSON.parse(s)),
    )
    .catch(() => []);
  await publish(
    name,
    "events.json",
    [...rows, { time: new Date().toISOString(), message, progress }].slice(-150),
  );
}
function nativeAction(name: string, operation: Parameters<typeof projectOperation>[1]) {
  return projectOperation(directory(name), operation, (line, progress) =>
    reportEvent(name, line, progress),
  );
}
const settingsRevision = (spec: z.infer<typeof nativeRequest>) =>
  createHash("sha256").update(JSON.stringify(spec)).digest("hex");
let accepting = false;

function directory(name: string) {
  return join(state, deploymentName.parse(name));
}
async function publicationLinks() {
  const config = await readFile("/etc/private-server/nginx.conf", "utf8").catch(() => "");
  const links = new Map<number, string>();
  for (const m of config.matchAll(/^\s*(?:# )?listen\s+(\d+\.\d+\.\d+\.\d+):(\d+)\s+ssl;/gm)) {
    const port = Number(m[2]);
    if (m[1] && port > 1023) links.set(port, "https://" + m[1] + ":" + port + "/");
  }
  return links;
}
function project(name: string) {
  return `private-server-${createHash("sha256").update(name).digest("hex").slice(0, 16)}`;
}

async function docker(args: string[]) {
  const { stdout } = await exec("/usr/bin/docker", args, {
    cwd: state,
    timeout: 125_000,
    maxBuffer: 256 * 1024,
    env: { PATH: "/usr/bin:/bin", HOME: state, DOCKER_HOST: "unix:///var/run/docker.sock" },
  });
  return stdout;
}

async function publish(name: string, file: string, value: unknown) {
  const path = directory(name);
  const temp = join(path, randomUUID());
  await writeFile(temp, JSON.stringify(value, null, 2), { flag: "wx", mode: 0o600 });
  await rename(temp, join(path, file));
}

async function load(name: string) {
  return storedSchema.parse(JSON.parse(await readFile(join(directory(name), "state.json"), "utf8")));
}

const runtimeSchema = z.record(serviceName, runtimeValues);
async function installedRuntime(name: string) {
  const spec = z.object({
    services: z.record(
      serviceName,
      z.object({ environment: z.record(z.string(), z.string()).optional() }),
    ),
  });
  const parsed = spec.parse(JSON.parse(await readFile(join(directory(name), "compose.json"), "utf8")));
  return runtimeSchema.parse(
    Object.fromEntries(
      Object.entries(parsed.services).map(([service, settings]) => [
        service,
        Object.fromEntries(
          Object.entries(settings.environment ?? {}).map(([k, v]) => [
            k,
            v.replaceAll(/\$\$/g, () => "$"),
          ]),
        ),
      ]),
    ),
  );
}
export function composeDocument(
  images: Deployment["images"],
  runtime: NewDeployment["runtime"] = {},
  data?: DataPlan,
  project?: string,
) {
  return {
    services: Object.fromEntries(
      Object.entries(images).map(([name, reference]) => {
        const target = data?.volumes.find((v) => v.service === name)?.target;
        const uid = target === "/var/lib/postgresql" ? 70 : 999;
        return [
          name,
          {
            image: reference,
            ...(project === "portal-web" &&
            name === "web" &&
            /^(?:docker\.io\/)?nginxinc\/nginx-unprivileged@sha256:[a-f0-9]{64}$/.test(reference)
              ? { ports: ["127.0.0.1:981:8080"], networks: ["edge"] }
              : { networks: ["lab"] }),
            ...(data?.volumes.some((v) => v.service === name && v.target !== "/data")
              ? {
                  user: `${uid}:${uid}`,
                  tmpfs: [
                    "/tmp:rw,noexec,nosuid,nodev,size=16m",
                    `/var/run/postgresql:rw,noexec,nosuid,nodev,uid=${uid},gid=${uid},mode=0700`,
                  ],
                  healthcheck: {
                    test: ["CMD", "pg_isready", "-U", "postgres"],
                    interval: "3s",
                    timeout: "3s",
                    retries: 14,
                  },
                }
              : {}),
            ...(data?.volumes.some((v) => v.service === name)
              ? { volumes: volumeOptions(data).filter((_, i) => data.volumes[i]?.service === name) }
              : {}),
            ...(runtime[name]
              ? {
                  environment: Object.fromEntries(
                    Object.entries(runtime[name]).map(([key, v]) => [
                      key,
                      v.replaceAll("$", () => "$$"),
                    ]),
                  ),
                }
              : {}),
            pull_policy: "never",
            restart: "no",

            read_only: true,
            ...(data?.volumes.some((v) => v.service === name && v.target !== "/data")
              ? {}
              : { tmpfs: ["/tmp:rw,noexec,nosuid,nodev,size=16m"] }),
            cap_drop: ["ALL"],
            security_opt: ["no-new-privileges:true"],
            mem_limit: data?.volumes.some((v) => v.service === name && v.target !== "/data")
              ? "256m"
              : "96m",
            cpus: 0.35,
            pids_limit: 48,
            logging: { driver: "local", options: { "max-size": "2m", "max-file": "2" } },
          },
        ];
      }),
    ),
    networks: { lab: { internal: true }, ...(project === "portal-web" ? { edge: {} } : {}) },
  };
}

function compose(name: string, args: string[]) {
  return docker([
    "compose",
    "--project-name",
    project(name),
    "-f",
    join(directory(name), "compose.json"),
    ...args,
  ]);
}

function appendEvent(item: Deployment, status: Deployment["status"] | "failed-restored") {
  return [
    ...(item.history ?? []),
    { at: new Date().toISOString(), operation: item.operation, status },
  ].slice(-25);
}

async function runOperation(
  item: Deployment,
  action: () => Promise<void>,
  resulting: "running" | "stopped" | "retired",
) {
  const started = Date.now();
  working.add(item.name);
  try {
    await publish(item.name, "state.json", { ...item, status: "installing", durationMs: null });
    await reportEvent(item.name, "Inicio · " + item.operation);
    await action();
    await reportEvent(item.name, "Operación completada");
    item.history = appendEvent(item, resulting);
    await publish(item.name, "state.json", {
      ...item,
      status: resulting,
      durationMs: Date.now() - started,
    });
  } catch (reason) {
    const details = reason as { stderr?: string; message?: string; code?: string | number };
    const safeLines = (details.stderr ?? "")
      .split("\n")
      .filter((l) =>
        /permission denied|not found|unknown flag|cannot connect|invalid compose|operation not permitted|missing file|not a tty|unhealthy|error response|failed to solve/i.test(
          l,
        ),
      )
      .slice(-2)
      .map((l) =>
        l
          .replace(/[^\s]+@[^\s]+|[a-f0-9]{28,}|\S+(_PASSWORD|SECRET|TOKEN|URL)\S*/gi, "[privado]")
          .slice(0, 200),
      );
    console.error(
      "Compose",
      item.name,
      details.code,
      details.message?.split("\n")[0]?.split(" ").slice(0, 7).join(" "),
      safeLines,
    );
    const cause = reason instanceof Error ? reason.message : "";
    const restored = reason instanceof RestoredSettings || reason instanceof RecoveredUpgrade;
    const hint =
      restored ||
      cause.startsWith("La revisión pudo recibir escrituras.") ||
      cause.startsWith("La actualización requiere identificar")
        ? cause
        : details.code === "ENOENT"
          ? "No se encontró la revisión o su configuración persistente. Si no se crearon servicios, vuelve a intentar la instalación o retira el registro."
          : details.code === "EEXIST"
            ? "La carpeta o el archivo ya existe. Se conservaron los datos anteriores."
            : /^(El proyecto |Volumen |Falta la variable |Origen de solo lectura |Servicio ausente |Servicio sin disponibilidad |Hay contenedores |El puerto HTTPS |El almacenamiento |No hay espacio |Falta autorización|Revisión sin proteger|Credenciales de aplicación)/.test(
                  cause,
                )
              ? cause.split("\n")[0]?.slice(0, 200)
              : "Consulta el último paso y comprueba el disco y los servicios.";
    await reportEvent(item.name, "Error · " + item.operation + " · " + hint).catch(() => undefined);
    item.history = appendEvent(item, restored ? "failed-restored" : "failed");
    await publish(item.name, "state.json", {
      ...item,
      status: restored ? "running" : "failed",
      durationMs: Date.now() - started,
    }).catch(() => undefined);
    console.error("Operación de despliegue fallida", item.name, item.operation);
  } finally {
    working.delete(item.name);
  }
}

function repositoryOf(reference: string) {
  const repo = reference.split("@")[0] ?? "";
  if (repo.startsWith("docker.io/")) return repo;
  return repo.includes("/") ? "docker.io/" + repo : "docker.io/library/" + repo;
}
export function canRestoreImages(
  sources: Deployment["sources"],
  images: Deployment["images"],
  allowed: ReadonlySet<string>,
) {
  const entries = Object.entries(images);
  if (!sources?.length || entries.length !== sources.length) return false;
  return entries.every(([name, reference]) => {
    const repository = repositoryOf(reference);
    return (
      digest.safeParse(reference).success &&
      allowed.has(repository) &&
      sources.some((row) => row.name === name && row.image.split(":")[0] === repository)
    );
  });
}
async function pullImages(services: NewDeployment["services"]) {
  const images: Deployment["images"] = {};
  for (const service of services) {
    await docker(["image", "pull", service.image]);
    const values: unknown = JSON.parse(
      await docker(["image", "inspect", "--format", "{{json .RepoDigests}}", service.image]),
    );
    const repo = service.image.split(":")[0];
    const records = z.array(digest).parse(values);
    const reference = records.find((item) => repositoryOf(item) === repo);
    if (!reference) throw new Error("Missing verified digest");
    images[service.name] = reference;
  }
  return images;
}

export async function restorePersistent() {
  await recoverDomains().catch(() => console.error("Revisa el diario de dominios antes de publicar."));
  const names = await readdir(state);
  for (const name of names.filter((n) => deploymentName.safeParse(n).success)) {
    try {
      const item = await load(name).catch(() => undefined);
      if (item?.native && item.operation === "variables") {
        const dir = directory(name);
        const pending = await readFile(join(dir, "variables.pending"), "utf8").catch((e) => {
          if (e.code !== "ENOENT") throw e;
        });
        if (pending) {
          const spec = nativeRequest.parse(JSON.parse(pending));
          if (
            spec.name !== name ||
            spec.expectedUuid !== item.native.uuid ||
            spec.folder !== item.native.folder ||
            spec.source.commit !== item.source?.commit
          )
            throw Error(storageError);
          await publish(name, "project.json", spec);
          await nativeAction(name, "start");
          await unlink(join(dir, "variables.pending"));
          await publish(name, "state.json", {
            ...item,
            history: appendEvent(item, "failed-restored"),
            status: "running",
          });
          await reportEvent(name, "Se recuperaron las variables anteriores tras una interrupción.");
          continue;
        }
      }
      if (
        item?.native &&
        (await readFile(join(directory(name), "origins.pending"), "utf8").catch(() => undefined))
      ) {
        const spec = nativeRequest.parse(
          JSON.parse(await readFile(join(directory(name), "project.json"), "utf8")),
        );
        const saved = JSON.parse(await readFile(join(directory(name), "origins.pending"), "utf8"));
        const routes = (await installedDomains())
          .filter((d) => d.project === name)
          .map((d) => "https://" + d.host);
        const managed = new Set<string>(saved.managed ?? []);
        const origins = new Set(
          String(saved.before ?? "")
            .split(",")
            .map((value) => value.trim())
            .filter((value) => value && !managed.has(value)),
        );
        for (const entry of routes) origins.add(entry);
        if (!origins.size && saved.before !== undefined)
          throw Error("Falta un origen autorizado durante la recuperación.");
        if (origins.size) spec.values[saved.originKey] = [...origins].join(",");
        else delete spec.values[saved.originKey];
        await publish(name, "project.json", spec);
        if (item.status === "running") await nativeAction(name, "start");
        await rename(
          join(directory(name), "origins.pending"),
          join(directory(name), "origins.recovered"),
        );
      }
      if (
        item?.native &&
        ["installing", "interrupted", "failed"].includes(item.status) &&
        item.operation === "update"
      ) {
        const recovered = await recoverUpgrade(directory(name), (message) => reportEvent(name, message));
        const current = nativeRequest.parse(
          recovered ?? JSON.parse(await readFile(join(directory(name), "project.json"), "utf8")),
        );
        if (
          current.name !== name ||
          current.folder !== item.native.folder ||
          current.expectedUuid !== item.native.uuid
        )
          throw Error(storageError);
        item.source = current.source;
        item.status = "running";
        await publish(name, "state.json", item);
      }
      if (item?.native && item.status === "installing") {
        await reportEvent(
          name,
          "Operación interrumpida · Revisa los pasos y elige Iniciar para continuar.",
        );
        await publish(name, "state.json", { ...item, status: "interrupted" });
        if (item.operation === "install") {
          await runOperation(item, () => nativeAction(name, "install"), "running");
        }
        continue;
      }
      if (item?.native && item.status === "running") {
        const current = await docker([
          "ps",
          "--filter",
          "label=com.docker.compose.project=ps-" + name,
          "--quiet",
        ]);
        if (current.trim()) {
          const actual = (
            await docker([
              "ps",
              "--filter",
              "label=com.docker.compose.project=ps-" + name,
              "--format",
              '{{.Label "com.docker.compose.service"}} {{.Status}}',
            ])
          )
            .trim()
            .split("\n");
          if (await runtimeHealthy(directory(name), actual)) continue;
        }
        await runOperation(item, () => projectOperation(directory(name), "start"), "running");
        continue;
      }
      if (!item?.data || item.status !== "running" || !Object.keys(item.images).length) continue;
      if (
        !item.sources?.length ||
        item.sources.some((s) => !imageAllowlist.has(s.image.split(":")[0] ?? ""))
      )
        continue;
      const persistent = item.data;
      try {
        await ensureData(item.data);
        const instances = await compose(item.name, ["ps", "--status", "running", "--quiet"]);
        if (instances.trim()) continue;
        item.operation = "boot";
        await runOperation(
          item,
          async () => {
            const runtime = await installedRuntime(item.name);
            await publish(
              item.name,
              "compose.json",
              composeDocument(item.images, runtime, item.data, item.name),
            );
            await ensureData(persistent);
            await compose(item.name, [
              "up",
              "--detach",
              "--no-build",
              "--pull",
              "never",
              "--wait",
              "--wait-timeout",
              "45",
            ]);
          },
          "running",
        );
      } catch {
        console.error("Inicio preventivo bloqueado", item.name);
      }
    } catch {
      console.error("Recuperación pendiente", name);
    }
  }
}

export function createRunner() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb" }));
  // While the independent updater replaces the platform, no new mutating operation may start.
  app.use((req, res, next) => {
    if (req.method === "GET" || !updateInProgress()) return next();
    res
      .status(409)
      .json({ error: "Private Server se está actualizando. Vuelve a intentarlo al terminar." });
  });
  async function renew() {
    if (working.size || accepting || updateInProgress()) return;
    accepting = true;
    try {
      for (const d of await installedDomains()) {
        if (d.days > 30) continue;
        try {
          const item = await load(d.project);
          if (!item.native?.port || item.status === "retired") continue;
          await issueDomain(d.host, d.project, item.native.port);
          await auditDomain(d.host, d.project, "Renovación automática");
        } catch {
          await auditDomain(d.host, d.project, "Error de renovación");
        }
      }
    } finally {
      accepting = false;
    }
  }
  const scheduled = () =>
    void renew().catch(() => console.error("No se pudo comprobar el vencimiento HTTPS"));
  setTimeout(scheduled, 90000).unref();
  setInterval(scheduled, 86400000).unref();
  const retention = policyStore(state);
  // Runs only when the administrator enabled automatic retention and nothing else is running.
  async function applyRetention() {
    const { policy } = await retention.read();
    if (!policy.auto || working.size || accepting || updateInProgress()) return;
    accepting = true;
    try {
      await tracked(tracker, "policy", "Limpieza por política de retención", async (handle) => {
        const device = (await lstat("/")).dev;
        const selection = policySelection(
          policy,
          await residuals(state, revisionRoot),
          (await inspectRevisions(revisionRoot, 0, device).catch(() => null)) ?? [],
        );
        const total = selection.residuals.length + selection.archives.length;
        handle.update({ done: 0, total, unit: "items" });
        let removed = 0;
        let freed = 0;
        let error: string | undefined;
        try {
          if (selection.residuals.length) {
            const result = await cleanResiduals(state, revisionRoot, selection.residuals, (done) =>
              handle.update({ done }),
            );
            removed += result.removed.length;
            freed += result.freed;
          }
          if (selection.archives.length) {
            const result = await cleanArchives(
              revisionRoot,
              0,
              device,
              { confirmation: "LIBERAR", ids: selection.archives },
              (done) => handle.update({ done: selection.residuals.length + done }),
            );
            removed += result.removed.length;
            freed += Math.max(0, result.delta);
          }
        } catch {
          error = "La limpieza automática se detuvo. Revisa el almacenamiento interno.";
        }
        await retention.recordRun({ at: new Date().toISOString(), removed, freed, error });
      });
    } finally {
      accepting = false;
    }
  }
  const retentionTick = () =>
    void applyRetention().catch(() => console.error("No se pudo aplicar la política de retención"));
  setTimeout(retentionTick, 15 * 60_000).unref();
  setInterval(retentionTick, 6 * 3_600_000).unref();
  registerRecovery(
    app,
    async (name) => {
      if (working.size || accepting) throw Error();
      const item = await load(name);
      if (!item?.native || item.status === "retired") throw Error();
      const { spec } = await installedSettings(directory(name), name);
      const domains = (await installedDomains()).filter((d) => d.project === name).map((d) => d.host);
      return { site: spec, domains };
    },
    async (folder) => {
      for (const id of await readdir(state)) {
        if (!deploymentName.safeParse(id).success) continue;
        const app = await load(id);
        if ((app.native ?? app.data)?.folder === folder) return true;
      }
      const base = join("/mnt/private-storage", "deployments", folder);
      const containers = await docker(["ps", "--all", "--quiet"]);
      for (const id of containers.trim().split(/\s+/).filter(Boolean)) {
        const paths = await docker([
          "inspect",
          "--format",
          "{{range .Mounts}}{{println .Source}}{{end}}",
          id,
        ]);
        if (
          paths
            .split("\n")
            .some(
              (s) =>
                s.startsWith("/") &&
                (s === "/" || s === base || s.startsWith(base + "/") || base.startsWith(s + "/")),
            )
        )
          return true;
      }
      return false;
    },
    async (spec) => {
      if (working.size || accepting) throw Error();
      accepting = true;
      try {
        if (
          (await readdir(state)).includes(spec.name) ||
          !spec.digest ||
          !spec.values ||
          spec.replaceCommit
        )
          throw Error();
        const external = await inspectExternalStorage();
        if (external.uuid !== spec.expectedUuid || external.state !== "operativo") throw Error();
        if (spec.hostname && (await installedDomains()).some((d) => d.host === spec.hostname))
          throw Error();
        if (
          (
            await docker([
              "ps",
              "--all",
              "--quiet",
              "--filter",
              "label=com.docker.compose.project=ps-" + spec.name,
            ])
          ).trim()
        )
          throw Error();
        const policy = await saveProject(directory(spec.name), spec, true);
        const deployment: Deployment = {
          name: spec.name,
          created: new Date().toISOString(),
          operation: "reconnect",
          status: "installing",
          durationMs: null,
          images: {},
          source: spec.source,
          native: { folder: spec.folder, uuid: spec.expectedUuid, port: policy.port },
        };
        void runOperation(
          deployment,
          async () => {
            await projectOperation(directory(spec.name), "reconnect", (msg) =>
              reportEvent(spec.name, msg),
            );
            await reportEvent(
              spec.name,
              "Datos vinculados. Revisa las publicaciones HTTPS antes de abrir el servicio.",
            );
          },
          "running",
        );
      } finally {
        accepting = false;
      }
    },
  );
  app.get("/deployments/:name/configuration", async (req, res) => {
    const name = deploymentName.parse(req.params.name);
    const item = await load(name);
    if (!item?.native || item.status === "retired") return res.sendStatus(404);
    const { spec, fields } = await installedSettings(directory(name), name);
    res.set("Cache-Control", "no-store").json({ fields, revision: settingsRevision(spec) });
  });
  app.post("/deployments/:name/configuration", async (req, res) => {
    const data = z
      .strictObject({
        revision: z.string().regex(/^[0-9a-f]{64}$/),
        changes: runtimeValues,
        remove: z.array(runtimeKey).max(48).default([]),
        confirmed: z.literal(true),
      })
      .safeParse(req.body);
    if (!data.success || (!Object.keys(data.data.changes).length && !data.data.remove.length))
      return res.status(400).json({ error: "Escribe al menos un cambio válido." });
    if (working.size || accepting)
      return res.status(409).json({ error: "Espera a que termine la operación en curso." });
    accepting = true;
    try {
      const name = deploymentName.parse(req.params.name);
      const item = await load(name);
      const dir = directory(name);
      if (!item?.native || item.status !== "running")
        return res.status(409).json({ error: "La aplicación debe estar en marcha." });
      const installed = await installedSettings(dir, name);
      const previous = installed.spec;
      if (
        previous.folder !== item.native.folder ||
        previous.expectedUuid !== item.native.uuid ||
        previous.source.commit !== item.source?.commit ||
        settingsRevision(previous) !== data.data.revision
      )
        return res.status(409).json({ error: "Cambió la instalación. Recarga las variables." });
      const updated = changedSettings(installed, data.data.changes, data.data.remove);
      item.operation = "variables";
      void runOperation(
        item,
        async () => {
          await publish(name, "variables.pending", previous);
          try {
            await publish(name, "project.json", updated);
            await nativeAction(name, "start");
            await unlink(join(dir, "variables.pending"));
          } catch {
            await publish(name, "project.json", previous);
            await nativeAction(name, "start");
            await unlink(join(dir, "variables.pending"));
            throw new RestoredSettings(
              "No se aplicaron los cambios. La configuración anterior volvió a funcionar.",
            );
          }
        },
        "running",
      );
      return res.status(202).json({ name, status: "installing" });
    } catch {
      return res
        .status(400)
        .json({ error: "Revisa los valores, los campos gestionados y el almacenamiento." });
    } finally {
      accepting = false;
    }
  });
  app.get("/deployments/:name/variables", async (req, res) => {
    const id = deploymentName.parse(req.params.name);
    const item = await load(id);
    if (!item?.native) return res.sendStatus(404);
    const saved = nativeRequest.parse(
      JSON.parse(await readFile(join(directory(id), "project.json"), "utf8")),
    );
    return res.json({
      keys: Object.entries(saved.values)
        .filter(([, v]) => v.trim())
        .map(([k]) => k),
      revision: saved.source.commit,
    });
  });
  app.get("/deployments/domains/inventory", async (_req, res) => {
    const network = await sitePolicy();
    const address = network?.ip;
    const authority = await certificateAuthority().catch(() => undefined);
    const domains = await installedDomains();
    const panel = new X509Certificate(await readFile("/etc/private-server/tls/server.crt"));
    const panelAuthority = await readFile("/etc/private-server/tls/panel-root.crt")
      .then((bytes) => {
        const root = new X509Certificate(bytes);
        if (!root.ca || !panel.verify(root.publicKey)) return;
        return describe(root);
      })
      .catch(() => undefined);
    return res.json({
      domains,
      address,
      tunnel: network?.tunnel,
      authority,
      history: await domainHistory(),
      panelAuthority,
      panel: { host: "private-server.lan", ip: network?.ip, ...describe(panel) },
    });
  });
  app.post("/deployments/domains/publish", async (req, res) => {
    const payload = publishDomain.safeParse(req.body);
    if (!payload.success)
      return res.status(400).json({
        field: "host",
        error: "Escribe un nombre privado válido, por ejemplo galeria.home.arpa.",
      });
    if (working.size || accepting)
      return res.status(409).json({ error: "Espera a que termine el despliegue." });
    accepting = true;
    const { host, project, action, previous } = payload.data;
    try {
      const item = await load(project);
      await recoverDomains();
      const domains = await installedDomains();
      const current = domains.find((d) => d.host === host);
      if (action === "remove" && current?.project !== project)
        return res.status(409).json({ error: "El dominio pertenece a otra aplicación." });
      if (action === "renew" && current?.project !== project)
        return res.status(409).json({ error: "Selecciona un dominio publicado." });
      if (
        action === "edit" &&
        (!previous ||
          previous === host ||
          !domains.some((d) => d.host === previous && d.project === project))
      )
        return res.status(409).json({ field: "host", error: "Elige otro nombre para el dominio." });
      if (
        !item.native?.port ||
        (action !== "remove" && item.status !== "running") ||
        (action !== "remove" &&
          !(
            await docker(["ps", "--filter", "label=com.docker.compose.project=ps-" + project, "-q"])
          ).trim())
      )
        return res.status(409).json({ field: "project", error: "Elige un proyecto web en marcha." });
      if (
        ["private-server.lan", "private-server.home.arpa", "private-server.internal"].includes(host) ||
        (current && (current.project !== project || !["renew", "remove"].includes(action)))
      )
        return res
          .status(409)
          .json({ field: "host", error: "El nombre ya está publicado para otra aplicación." });
      const dir = directory(project);
      const stored = nativeRequest.parse(JSON.parse(await readFile(join(dir, "project.json"), "utf8")));
      if (stored.name !== project) throw Error();
      const originKey =
        stored.compose?.origins ??
        Object.keys(stored.values).find((k) => /^(?:WEB|CORS|ALLOWED)_ORIGINS$/.test(k));
      const before = originKey ? stored.values[originKey] : undefined;
      const updated = adjustOrigins(
        originKey && before === undefined && action !== "remove" && action !== "renew" ? "" : before,
        action,
        host,
        previous,
      );
      const alter = Boolean(originKey && updated !== before);
      if (alter && originKey) {
        if (!updated)
          return res.status(409).json({
            field: "host",
            error: "Configura un origen HTTPS alternativo antes de retirar el último.",
          });
        const managed = domains.filter((d) => d.project === project).map((d) => "https://" + d.host);
        await publish(project, "origins.pending", { before, originKey, managed });
        stored.values[originKey] = updated;
        await publish(project, "project.json", stored);
      }
      try {
        if (alter && item.status === "running") await nativeAction(project, "start");
        if (action === "remove") await removeDomain(host, project);
        else {
          await issueDomain(host, project, item.native.port, action === "edit" ? previous : undefined);
          if (action === "edit" && previous) {
            await auditDomain(previous, project, "Sustituido").catch(() =>
              console.error("Historial de edición pendiente"),
            );
          }
        }
      } catch (err) {
        if (alter && originKey) {
          if (before === undefined) delete stored.values[originKey];
          else stored.values[originKey] = before;
          await publish(project, "project.json", stored);
          if (item.status === "running") await nativeAction(project, "start");
          await rename(join(dir, "origins.pending"), join(dir, "origins.rolled-back"));
        }
        throw err;
      }
      if (alter) await rename(join(dir, "origins.pending"), join(dir, "origins.applied"));
      if (action === "remove") {
        await auditDomain(host, project, "Retirado");
        return res.json({ host, project });
      }
      await auditDomain(
        host,
        project,
        action === "renew" ? "Renovado" : action === "edit" ? "Modificado" : "Publicado",
      );
      await reportEvent(project, "Dominio publicado · " + host);
      return res.status(201).json({ host, project });
    } catch {
      return res.status(409).json({
        error:
          "No se pudo publicar el dominio. Comprueba el montaje, los servicios y la validación HTTPS.",
      });
    } finally {
      accepting = false;
    }
  });
  const limitsSchema = z
    .tuple([z.int().min(1), z.int(), z.int().max(100)])
    .refine(([low, high, critical]) => low < high && high < critical);
  const limitsFile = join(state, ".disk-limits.json");
  app.post("/deployments/storage/limits", async (req, res) => {
    const limits = limitsSchema.safeParse(req.body);
    if (!limits.success) return res.status(400).json({ error: "Porcentajes incorrectos." });
    const temp = join(state, ".limits-" + randomUUID());
    await writeFile(temp, JSON.stringify(limits.data), { flag: "wx", mode: 0o600 });
    await rename(temp, limitsFile);
    return res.json(limits.data);
  });
  app.get("/deployments/storage/policy", async (_req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const { policy, lastRun } = await retention.read();
      const device = (await lstat("/")).dev;
      const due = policySelection(
        policy,
        await residuals(state, revisionRoot),
        (await inspectRevisions(revisionRoot, 0, device).catch(() => null)) ?? [],
      );
      return res.json({
        policy,
        lastRun,
        due: { items: due.residuals.length + due.archives.length, bytes: due.bytes },
      });
    } catch {
      return res.status(409).json({ error: "No se pudo leer la política de retención." });
    }
  });
  app.post("/deployments/storage/policy", async (req, res) => {
    const payload = retentionPolicy.safeParse(req.body);
    if (!payload.success)
      return res
        .status(400)
        .json({ error: "Indica días enteros entre 1 y 365 para cada tipo de recurso." });
    try {
      await retention.save(payload.data);
      return res.json({ policy: payload.data });
    } catch {
      return res.status(409).json({ error: "No se pudo guardar la política. Revisa el disco interno." });
    }
  });
  app.get("/deployments/storage/system", async (_req, res) => {
    const names = new Map<string, string>();
    for (const name of await readdir(state)) {
      if (deploymentName.safeParse(name).success) names.set(project(name), name);
    }
    res.set("Cache-Control", "private, no-store");
    const archives = await inspectRevisions(revisionRoot, 0, (await lstat("/")).dev).catch(() => null);
    const report = await systemInventory(names);
    const disk = await inspectExternalStorage();
    const usage = await platformSpace(
      state,
      disk.uuid && disk.uuid === report.external && disk.state === "operativo" ? disk.path : undefined,
    );
    const limits = await readFile(limitsFile, "utf8")
      .then((raw) => limitsSchema.parse(JSON.parse(raw)))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
    res.json({ ...report, archives, usage, limits });
  });
  app.post("/deployments/storage/archives", async (req, res) => {
    if (accepting || working.size)
      return res.status(409).json({ error: "Espera a que termine el despliegue." });
    accepting = true;
    try {
      return res.json(
        await tracked(tracker, "archives", "Limpieza de descargas comprimidas", async (handle) =>
          cleanArchives(revisionRoot, 0, (await lstat("/")).dev, req.body, (done, total) =>
            handle.update({ done, total, unit: "items" }),
          ),
        ),
      );
    } catch {
      return res.status(409).json({ error: "Revisa la selección y actualiza el inventario." });
    } finally {
      accepting = false;
    }
  });
  const dockerRequest = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("preview") }),
    z.strictObject({ action: z.literal("status") }),
    z.strictObject({
      action: z.literal("clean"),
      items: z
        .array(z.string().regex(/^(?:container|image|network|volume|cache):[A-Za-z0-9_.:-]{1,160}$/))
        .min(1)
        .max(500),
      includeRecovery: z.boolean().default(false),
      confirmation: z.literal("LIBERAR"),
      volumeConfirmation: z.literal("ELIMINAR VOLÚMENES").optional(),
    }),
  ]);
  type DockerJob = {
    phase: "idle" | "running" | "complete";
    done: number;
    total: number;
    removed: string[];
    failures: string[];
    skipped: number;
    freed: number;
    started?: string;
    updated?: string;
  };
  let dockerJob: DockerJob = {
    phase: "idle",
    done: 0,
    total: 0,
    removed: [],
    failures: [],
    skipped: 0,
    freed: 0,
  };
  async function dockerPlan() {
    const entries = [];
    for (const name of (await readdir(state)).filter((n) => deploymentName.safeParse(n).success)) {
      const entry = await load(name).catch(() => undefined);
      const retired = entry?.status === "retired";
      // Both naming schemes stay protected for every registered project.
      entries.push({ name, project: "ps-" + name, retired }, { name, project: project(name), retired });
    }
    const { snapshot, root } = await dockerSnapshot();
    return {
      root,
      items: planDockerCleanup(snapshot, await deploymentRefs(state, entries), [...imageAllowlist]),
    };
  }
  // Unused Docker resources, always recomputed before removing anything.
  app.post("/deployments/storage/docker", async (req, res) => {
    const payload = dockerRequest.safeParse(req.body);
    if (!payload.success) return res.status(400).json({ error: "Selección o confirmación incorrecta." });
    const input = payload.data;
    if (input.action === "status") return res.json(dockerJob);
    if (input.action === "preview") {
      try {
        return res.json({ items: (await dockerPlan()).items, job: dockerJob });
      } catch {
        return res.status(409).json({ error: "Docker no devolvió un inventario verificable." });
      }
    }
    if (input.items.some((key) => key.startsWith("volume:")) && !input.volumeConfirmation)
      return res.status(400).json({
        error: "Para borrar volúmenes escribe ELIMINAR VOLÚMENES.",
        field: "volumeConfirmation",
      });
    if (accepting || working.size || dockerJob.phase === "running")
      return res.status(409).json({ error: "Espera a que termine la operación en curso." });
    accepting = true;
    let detached = false;
    try {
      const plan = await dockerPlan();
      const selection = expandSelection(plan.items, input.items, {
        includeRecovery: input.includeRecovery,
        volumes: Boolean(input.volumeConfirmation),
      });
      if (!selection.items.length)
        return res.status(409).json({
          error: "Los recursos seleccionados ya no existen o ahora están en uso. Actualiza la lista.",
        });
      const before = await freeBytes(plan.root);
      const now = new Date().toISOString();
      const job: DockerJob = {
        phase: "running",
        done: 0,
        total: selection.items.length,
        removed: [],
        failures: [],
        skipped: selection.skipped.length,
        freed: 0,
        started: now,
        updated: now,
      };
      dockerJob = job;
      const handle = tracker.start("docker", "Limpieza de Docker", {
        done: 0,
        total: job.total,
        unit: "items",
      });
      detached = true;
      void (async () => {
        for (const item of selection.items) {
          handle.update({ done: job.done, detail: item.name });
          try {
            await removeDockerItem(docker, item);
            job.removed.push(item.name);
          } catch {
            job.failures.push(
              "No se pudo eliminar " +
                item.name +
                ". Puede que algo haya empezado a usarlo; actualiza la lista y reinténtalo.",
            );
          }
          job.done++;
          job.updated = new Date().toISOString();
        }
        job.freed = Math.max(0, (await freeBytes(plan.root)) - before);
      })()
        .catch(() => job.failures.push("La limpieza se interrumpió."))
        .finally(() => {
          job.phase = "complete";
          job.updated = new Date().toISOString();
          handle.end();
          accepting = false;
        });
      return res.status(202).json(job);
    } catch {
      return res.status(409).json({
        error: "Docker no completó la limpieza. Actualiza el inventario y revisa los servicios.",
      });
    } finally {
      if (!detached) accepting = false;
    }
  });
  let activeTrash: string | undefined;
  app.post("/deployments/storage/trash", async (req, res) => {
    const payload = trashRequest.safeParse(req.body);
    if (!payload.success) return res.status(400).json({ error: "Ruta o confirmación incorrecta." });
    const input = payload.data;
    const file = join(state, ".trash-" + input.uuid + ".json");
    if (input.action === "status" || input.action === "dismiss") {
      const raw = await readFile(file, "utf8").catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      if (!raw) return res.json({ phase: "idle" });
      const saved = JSON.parse(raw);
      if (saved.phase === "running" && activeTrash !== input.uuid) saved.phase = "interrupted";
      if (input.action === "status") return res.json(saved);
      if (saved.phase === "running")
        return res.status(409).json({ error: "Espera a que termine el vaciado." });
      await unlink(file).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
      return res.json({ phase: "idle" });
    }
    if (working.size || accepting)
      return res.status(409).json({ error: "Espera a que termine el despliegue." });
    accepting = true;
    let detached = false;
    try {
      const protectedRoots = new Set<string>();
      const active = (await readdir(state)).filter((n) => deploymentName.safeParse(n).success);
      for (const id of active) {
        const app = await load(id);
        const folder = (app.native ?? app.data)?.folder;
        if (folder) protectedRoots.add(join("/mnt/private-storage", "deployments", folder));
      }
      const list = await docker(["ps", "--all", "--quiet"]);
      for (const id of list.trim().split(/\s+/).filter(Boolean)) {
        const sources = await docker([
          "inspect",
          "--format",
          "{{range .Mounts}}{{println .Source}}{{end}}",
          id,
        ]);
        for (const path of sources.split("\n")) if (path.startsWith("/")) protectedRoots.add(path);
      }
      const inUse = async (target: string) => {
        for (const path of protectedRoots) {
          if (
            path === "/" ||
            path === target ||
            path.startsWith(target + "/") ||
            target.startsWith(path + "/")
          )
            return true;
        }
        return false;
      };
      if (input.action === "purge") {
        const progress: TrashProgress & {
          phase: string;
          total: number;
          force: boolean;
          started: string;
          updated: string;
          reason?: string;
          id?: string;
        } = {
          phase: "running",
          stage: "measuring",
          done: 0,
          files: 0,
          totalFiles: 0,
          bytes: 0,
          totalBytes: 0,
          total: input.ids.length,
          force: input.force,
          started: new Date().toISOString(),
          updated: new Date().toISOString(),
        };
        const persist = async () => {
          progress.updated = new Date().toISOString();
          const temp = join(state, ".trash-" + randomUUID() + ".partial");
          await writeFile(temp, JSON.stringify(progress), { mode: 0o600, flag: "wx" });
          await rename(temp, file);
        };
        await persist();
        activeTrash = input.uuid;
        detached = true;
        const handle = tracker.start("trash", "Vaciado de la papelera de TerraMaster", {
          done: 0,
          total: input.ids.length,
          unit: "items",
        });
        void trashOp(input, inUse, async (status) => {
          Object.assign(progress, status);
          const mib = (bytes: number) => (bytes / 1024 ** 2).toFixed(1).replace(".", ",") + " MiB";
          handle.update(
            status.stage === "measuring"
              ? { files: status.totalFiles, detail: "Midiendo el contenido" }
              : {
                  done: status.done,
                  total: input.ids.length,
                  unit: "items",
                  files: status.files,
                  detail: mib(status.bytes) + " de " + mib(status.totalBytes) + " liberados",
                },
          );
          await persist();
        })
          .then(
            () => {
              progress.phase = "complete";
            },
            (error) => {
              progress.phase = "blocked";
              progress.reason = blockReason(error);
              if (error instanceof TrashBlock && error.id) progress.id = error.id;
            },
          )
          .finally(async () => {
            try {
              await persist();
            } finally {
              handle.end();
              activeTrash = undefined;
              accepting = false;
            }
          })
          .catch(() => console.error("No se pudo guardar el resultado de la papelera."));
        return res.status(202).json(progress);
      }
      res.json(await trashOp(input, inUse));
    } catch (error) {
      if (error instanceof MeasureLimit)
        return res.status(409).json({
          error: "La medición superó el tiempo disponible. El tamaño se calculará al eliminar.",
        });
      const reason = error instanceof TrashBlock ? error.reason : undefined;
      res.status(409).json({
        error: reason
          ? blockMessages[reason]
          : "Acción bloqueada. Revisa el disco, las aplicaciones asociadas y la ruta protegida.",
        reason,
      });
    } finally {
      if (!detached) accepting = false;
    }
  });
  const retiredRequest = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("preview"), name: deploymentName }),
    z.strictObject({
      action: z.literal("purge"),
      name: deploymentName,
      token: z.string().regex(/^[a-f0-9]{64}$/),
      confirmation: deploymentName,
    }),
  ]);
  // Definitive removal of a retired project's exclusive resources, always previewed first.
  app.post("/deployments/storage/retired", async (req, res) => {
    const payload = retiredRequest.safeParse(req.body);
    if (!payload.success) return res.status(400).json({ error: "Solicitud o confirmación incorrecta." });
    const input = payload.data;
    if (input.action === "purge" && input.confirmation !== input.name)
      return res.status(400).json({ error: "Escribe el nombre exacto del proyecto para confirmar." });
    if (working.size || accepting)
      return res.status(409).json({ error: "Espera a que termine la operación en curso." });
    accepting = true;
    try {
      const entry = await load(input.name).catch(() => undefined);
      if (!entry) return res.status(404).json({ error: "El proyecto ya no existe." });
      if (entry.status !== "retired")
        return res
          .status(409)
          .json({ error: "Retira el proyecto antes de eliminarlo definitivamente." });
      const composeProject = entry.native ? "ps-" + entry.name : project(entry.name);
      if (
        (
          await docker(["ps", "-aq", "--filter", "label=com.docker.compose.project=" + composeProject])
        ).trim()
      )
        return res.status(409).json({ error: "El proyecto todavía tiene contenedores." });
      const others = (await readdir(state)).filter(
        (item) => item !== entry.name && deploymentName.safeParse(item).success,
      );
      const plan = await retiredPlan({
        name: entry.name,
        state,
        revisionRoot,
        others,
        docker,
        dataFolder: (entry.native ?? entry.data)?.folder,
        project: entry.native ? undefined : composeProject,
      });
      if (input.action === "preview") return res.json(plan);
      if (plan.token !== input.token)
        return res
          .status(409)
          .json({ error: "El inventario ha cambiado. Revisa de nuevo qué se elimina." });
      if (entry.native) await suspendDomains(entry.name);
      return res.json(
        await tracked(tracker, "retired", "Eliminación definitiva de " + entry.name, (handle) =>
          purgeRetired(plan, state, revisionRoot, docker, (done, total) =>
            handle.update({ done, total, unit: "items" }),
          ),
        ),
      );
    } catch {
      return res.status(409).json({
        error: "No se pudo preparar la eliminación. Actualiza el inventario y revisa el disco.",
      });
    } finally {
      accepting = false;
    }
  });
  const residualRequest = z.discriminatedUnion("action", [
    z.strictObject({ action: z.literal("preview") }),
    z.strictObject({
      action: z.literal("clean"),
      confirmation: z.literal("LIBERAR"),
      names: z.array(z.string().regex(residualName)).min(1).max(200),
    }),
  ]);
  app.post("/deployments/storage/residuals", async (req, res) => {
    const payload = residualRequest.safeParse(req.body);
    if (!payload.success) return res.status(400).json({ error: "Selección o confirmación incorrecta." });
    if (payload.data.action === "preview") return res.json(await residuals(state, revisionRoot));
    const names = payload.data.names;
    if (working.size || accepting)
      return res.status(409).json({ error: "Espera a que termine la operación en curso." });
    accepting = true;
    try {
      return res.json(
        await tracked(tracker, "residuals", "Limpieza de residuos del sistema", (handle) =>
          cleanResiduals(state, revisionRoot, names, (done, total, name) =>
            handle.update({ done, total, unit: "items", detail: name || undefined }),
          ),
        ),
      );
    } catch {
      return res
        .status(409)
        .json({ error: "No se pudo completar la limpieza. Actualiza el inventario." });
    } finally {
      accepting = false;
    }
  });
  app.post("/deployments/storage/inventory", async (req, res) => {
    const payload = diskQuery.safeParse(req.body);
    if (!payload.success) return res.status(400).json({ error: "Ruta o umbral no permitido." });
    if (accepting || (working.size && payload.data.measure))
      return res.status(409).json({ error: "El ejecutor está ocupado." });
    accepting = true;
    try {
      return res.json(
        payload.data.measure
          ? await tracked(tracker, "measure", "Cálculo del tamaño de carpetas", () =>
              inspectDisk(state, payload.data),
            )
          : await inspectDisk(state, payload.data),
      );
    } catch {
      return res
        .status(409)
        .json({ error: "Consulta bloqueada. Revisa el montaje, la ruta y los permisos." });
    } finally {
      accepting = false;
    }
  });
  // SMART needs raw device access that this sandbox lacks; a separate read-only unit collects it.
  let smartRunning = false;
  app.post("/deployments/storage/smart", async (req, res) => {
    if (!z.strictObject({}).safeParse(req.body ?? {}).success)
      return res.status(400).json({ error: "Solicitud no válida." });
    if (smartRunning) return res.status(409).json({ error: "La lectura SMART ya está en curso." });
    if (!(await stat("/etc/systemd/system/private-server-smart.service").catch(() => undefined)))
      return res
        .status(503)
        .json({ error: "Actualiza Private Server para habilitar la lectura SMART." });
    smartRunning = true;
    try {
      await new Promise<void>((resolve, reject) =>
        execFile(
          "/usr/bin/systemctl",
          ["start", "private-server-smart.service"],
          { timeout: 150000 },
          (error) => (error ? reject(error) : resolve()),
        ),
      );
      const report = await readSmartReport();
      if (!report) throw Error();
      return res.json(report);
    } catch {
      return res.status(502).json({ error: "No se pudo completar la lectura SMART." });
    } finally {
      smartRunning = false;
    }
  });
  app.get("/storage/status", async (_request, response) => {
    response.json(await inspectExternalStorage());
  });
  let importing = false;
  let inspecting = false;
  const importFailures = {
    mount:
      "No se pudo montar el disco en modo de solo lectura. Revisa su sistema de archivos y vuelve a conectarlo.",
    unmount:
      "El disco sigue en uso. Pausa o espera a que termine la importación en Photos y vuelve a intentarlo.",
  };
  app.get("/deployments/imports/disks", async (_req, res) => {
    res.set("Cache-Control", "private, no-store");
    const ready = await lstat("/etc/systemd/system/private-server-import-mount@.service")
      .then(() => lstat(importsRoot))
      .then((info) => info.isDirectory())
      .catch(() => false);
    const volumes = await discoverImportVolumes();
    // Open files tell whether an application (Photos importing) is still reading the disk.
    const withUse = await Promise.all(
      volumes.map(async (volume) =>
        volume.state === "montado" && volume.folder
          ? {
              ...volume,
              openFiles: await lstat(join(importsRoot, volume.folder))
                .then((info) => openFilesOn(info.dev))
                .catch(() => null),
            }
          : volume,
      ),
    );
    res.json({ ready, busy: importing, volumes: withUse });
  });
  const mountedVolume = async (uuid: string) => {
    const volume = (await discoverImportVolumes()).find((v) => v.uuid === uuid);
    return volume?.state === "montado" && volume.folder
      ? { ...volume, folder: volume.folder }
      : undefined;
  };
  // One folder level of a mounted disk so the administrator can pick what to import.
  app.post("/deployments/imports/browse", async (req, res) => {
    const payload = z
      .strictObject({
        uuid: volumeUuid,
        path: diskPath.default(""),
        target: importTarget.default("photos"),
      })
      .safeParse(req.body);
    if (!payload.success)
      return res.status(400).json({ error: "Carpeta no válida. Vuelve a la raíz del disco." });
    const volume = await mountedVolume(payload.data.uuid).catch(() => undefined);
    if (!volume) return res.status(409).json({ error: "Monta el disco antes de explorarlo." });
    try {
      return res.json(
        await browseVolume(
          join(importsRoot, volume.folder),
          payload.data.path,
          importProfiles[payload.data.target],
        ),
      );
    } catch {
      return res.status(409).json({
        error:
          "No se pudo abrir esa carpeta. Comprueba que el disco sigue conectado y vuelve a la raíz.",
      });
    }
  });
  // Read-only summary of a mounted disk or of a selection: space, folders and what the target accepts.
  app.post("/deployments/imports/inspect", async (req, res) => {
    const payload = z
      .strictObject({
        uuid: volumeUuid,
        paths: z
          .array(diskPath.refine((value) => value !== ""))
          .max(200)
          .optional(),
        target: importTarget.default("photos"),
      })
      .safeParse(req.body);
    if (!payload.success) return res.status(400).json({ error: "Disco o selección no válidos." });
    const profile = importProfiles[payload.data.target];
    if (inspecting)
      return res.status(409).json({ error: "Ya se está analizando un disco. Espera a que termine." });
    inspecting = true;
    const handle = tracker.start("import-inspect", "Análisis de un disco de importación");
    try {
      const volume = await mountedVolume(payload.data.uuid);
      if (!volume) return res.status(409).json({ error: "Monta el disco antes de analizarlo." });
      handle.update({ detail: volume.label ?? volume.folder });
      return res.json(
        await inspectVolume(join(importsRoot, volume.folder), undefined, {
          paths: payload.data.paths,
          profile,
        }),
      );
    } catch {
      return res.status(409).json({ error: "No se pudo leer el disco. Comprueba que sigue conectado." });
    } finally {
      handle.end();
      inspecting = false;
    }
  });
  app.post("/deployments/imports/:action", async (req, res) => {
    const action = z.enum(["mount", "unmount"]).safeParse(req.params.action);
    const payload = z.strictObject({ uuid: volumeUuid }).safeParse(req.body);
    if (!action.success || !payload.success) return res.status(400).json({ error: "Disco no válido." });
    if (importing) return res.status(409).json({ error: "Espera a que termine la operación anterior." });
    importing = true;
    const handle = tracker.start(
      "import-mount",
      action.data === "mount" ? "Montaje de un disco en solo lectura" : "Retirada de un disco",
    );
    const find = async () => (await discoverImportVolumes()).find((v) => v.uuid === payload.data.uuid);
    try {
      const volume = await find();
      if (!volume) return res.status(404).json({ error: "El disco ya no está conectado." });
      const target = action.data === "mount" ? "disponible" : "montado";
      if (
        volume.state !== target &&
        volume.state !== (action.data === "mount" ? "montado" : "disponible")
      )
        return res.status(409).json({ error: "Este disco no se puede usar para importar.", volume });
      if (action.data === "unmount" && volume.state === "montado" && volume.folder) {
        const open = await lstat(join(importsRoot, volume.folder))
          .then((info) => openFilesOn(info.dev))
          .catch(() => null);
        if (open)
          return res.status(409).json({
            error:
              "Hay " +
              open +
              (open === 1 ? " archivo abierto" : " archivos abiertos") +
              " en el disco. Espera a que Photos termine o pausa la importación y vuelve a intentarlo.",
            volume: { ...volume, openFiles: open },
          });
      }
      if (volume.state === target)
        await exec(
          "/usr/bin/systemctl",
          ["start", "private-server-import-" + action.data + "@" + payload.data.uuid + ".service"],
          { timeout: 170_000 },
        );
      return res.json(await find());
    } catch {
      return res
        .status(409)
        .json({ error: importFailures[action.data], volume: await find().catch(() => undefined) });
    } finally {
      handle.end();
      importing = false;
    }
  });
  async function activeOperations(): Promise<ActiveOperation[]> {
    const deployments: ActiveOperation[] = [];
    for (const name of working) {
      const events = await readFile(join(directory(name), "events.json"), "utf8")
        .then(
          (raw) =>
            JSON.parse(raw) as {
              time: string;
              message: string;
              progress?: { done: number; total: number };
            }[],
        )
        .catch(() => []);
      const start = events.findLastIndex((event) => event.message.startsWith("Inicio · "));
      const rows = events.slice(Math.max(0, start));
      const phase = rows.findLast((event) => event.progress)?.progress;
      deployments.push({
        id: "deployment-" + name,
        kind: "deployment",
        label: "Despliegue " + name,
        startedAt: rows[0]?.time ?? new Date().toISOString(),
        updatedAt: rows.at(-1)?.time ?? new Date().toISOString(),
        detail: rows.at(-1)?.message,
        ...(phase ? { done: phase.done, total: phase.total, unit: "steps" as const } : {}),
      });
    }
    // A disk left mounted may be feeding an import in Photos; it is reported, never unmounted.
    const mounted = await Promise.all(
      (await discoverImportVolumes())
        .filter((volume) => volume.state === "montado")
        .map(async (volume): Promise<ActiveOperation> => {
          const open = volume.folder
            ? await lstat(join(importsRoot, volume.folder))
                .then((info) => openFilesOn(info.dev))
                .catch(() => null)
            : null;
          return {
            id: "import-disk-" + volume.uuid,
            kind: "import-disk",
            label: "Disco de importación montado · " + (volume.label ?? volume.uuid),
            startedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            detail: open
              ? "En uso: " +
                open +
                (open === 1 ? " archivo abierto" : " archivos abiertos") +
                ". No lo desconectes."
              : open === 0
                ? "Sin archivos abiertos. Retíralo desde Almacenamiento cuando Photos termine de importar."
                : "Retíralo desde Almacenamiento cuando Photos termine de importar.",
          };
        }),
    );
    const generic: ActiveOperation[] = [];
    if (accepting && !tracker.list().length && !working.size)
      generic.push({
        id: "executor",
        kind: "executor",
        label: "Operación del ejecutor",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    if (recoveryActive())
      generic.push({
        id: "recovery",
        kind: "recovery",
        label: "Recuperación o exportación de un despliegue",
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    return [...deployments, ...tracker.list(), ...generic, ...mounted];
  }
  // Compact list of long operations for the panel; the state survives closing the browser.
  app.get("/deployments/operations", async (_req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      res.json({ operations: await activeOperations() });
    } catch {
      res.status(503).json({ error: "No se pudo consultar el estado de las operaciones." });
    }
  });
  // Read by the independent updater before it replaces the platform. Any failure here must be
  // treated by the updater as "unknown", never as "no operations".
  app.get("/operations/active", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      res.json({ operations: blockingLabels(await activeOperations()) });
    } catch {
      res.status(503).json({ error: "Estado de operaciones no disponible." });
    }
  });
  // Reboot and shutdown run a fixed systemctl command after a short delay so the reply arrives first.
  let powering: PowerAction | undefined;
  app.get("/system/power", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      res.json({ blockers: powerBlockers(await activeOperations()), pending: powering ?? null });
    } catch {
      res.status(503).json({ error: "Estado de operaciones no disponible." });
    }
  });
  app.post("/system/power", async (req, res) => {
    if (powering) return res.status(409).json({ error: "El servidor ya está procesando esa orden." });
    let decision: ReturnType<typeof evaluatePower>;
    try {
      decision = evaluatePower(req.body, powerBlockers(await activeOperations()));
    } catch {
      return res.status(503).json({ error: "Estado de operaciones no disponible." });
    }
    if (!decision.ok)
      return res.status(decision.status).json({ error: decision.error, blockers: decision.blockers });
    const action = decision.action;
    powering = action;
    accepting = true;
    res.status(202).json({ action, delaySeconds: powerDelayMs / 1000 });
    setTimeout(() => {
      execFile("/usr/bin/systemctl", [...powerCommand(action)], { timeout: 30000 }, (error) => {
        if (!error) return;
        console.error("No se pudo ordenar el reinicio o apagado.");
        powering = undefined;
        accepting = false;
      });
    }, powerDelayMs);
  });
  app.post("/storage/check", async (request, response) => {
    if (!z.strictObject({ confirmed: z.literal(true) }).safeParse(request.body).success) {
      response.status(400).json({ error: "Confirma la comprobación." });
      return;
    }
    try {
      response.json(await checkWriteAccess());
    } catch {
      response.status(409).json({ error: storageError });
    }
  });
  app.post(
    "/projects/:commit",
    express.raw({ type: "application/octet-stream", limit: "40mb" }),
    async (req, res) => {
      if (working.size || accepting || !Buffer.isBuffer(req.body)) return res.sendStatus(409);
      accepting = true;
      try {
        await stageSource(req.params.commit, req.body, req.query);
        return res.sendStatus(204);
      } catch {
        return res.sendStatus(422);
      } finally {
        accepting = false;
      }
    },
  );
  app.post("/deployments/check/plan", async (req, res) => {
    const payload = z
      .strictObject({
        name: deploymentName,
        folder: deploymentName.optional(),
        port: z.number().int().optional(),
        replaceCommit: repositorySource.shape.commit.optional(),
        expectedUuid: z.string().uuid().optional(),
      })
      .safeParse(req.body);
    if (!payload.success) return res.status(400).json({ field: "name", error: "Nombre no válido." });
    const { name, folder, expectedUuid, replaceCommit } = payload.data;
    const names = await readdir(state);
    if (!replaceCommit) {
      const inUse = await Promise.all(
        names
          .filter((n) => deploymentName.safeParse(n).success)
          .map((n) => load(n).catch(() => undefined)),
      );
      if (
        payload.data.port &&
        inUse.some((d) => d?.native?.port === payload.data.port && d?.status !== "retired")
      )
        return res.status(409).json({
          field: "name",
          error:
            "La entrada HTTPS de esta revisión ya está asignada. Retira primero el despliegue que la utiliza.",
        });
      if (folder && inUse.some((d) => (d?.native ?? d?.data)?.folder === folder))
        return res
          .status(409)
          .json({ field: "folder", error: "Otra aplicación ya registró esta carpeta." });
    }
    if (names.includes(name) && !replaceCommit)
      return res.status(409).json({ field: "name", error: "Ya existe un despliegue con este nombre." });
    if (folder) {
      const disk = await inspectExternalStorage();
      if (!disk.uuid || !disk.path || disk.uuid !== expectedUuid || disk.state !== "operativo")
        return res
          .status(409)
          .json({ field: "expectedUuid", error: "Se necesita el disco registrado y operativo." });
      if (!replaceCommit && (await readdir(join(disk.path, "deployments"))).includes(folder))
        return res.status(409).json({
          field: "folder",
          error: "La carpeta ya existe. Escribe otro nombre para proteger los datos existentes.",
        });
    }
    return res.json({ valid: true });
  });
  app.post("/deployments/compose", async (req, res) => {
    const input = nativeRequest.safeParse(req.body);
    if (!input.success)
      return res.status(400).json({ error: "Revisa los valores y el disco seleccionado." });
    if (working.size || accepting) return res.status(409).json({ error: "Hay una operación en curso." });
    accepting = true;
    try {
      const spec = input.data;
      if (spec.replaceCommit) {
        const previous = await load(spec.name);
        if (
          !previous.native ||
          !["running", "failed"].includes(previous.status) ||
          previous.native.folder !== spec.folder ||
          previous.native.uuid !== spec.expectedUuid ||
          previous.source?.commit !== spec.replaceCommit ||
          previous.source.file !== spec.source.file ||
          previous.source.repository !== spec.source.repository
        )
          return res
            .status(409)
            .json({ error: "Comprueba la revisión, el montaje y las variables guardadas." });
        previous.operation = "update";
        void runOperation(
          previous,
          async () => {
            const updated = await upgradeProject(directory(spec.name), spec, (msg) =>
              reportEvent(spec.name, msg),
            );
            previous.source = spec.source;
            previous.native = { folder: spec.folder, uuid: spec.expectedUuid, port: updated.port };
          },
          "running",
        );
        return res.status(202).json({ name: spec.name, status: "installing" });
      }
      if ((await readdir(state)).includes(spec.name))
        return res.status(409).json({ field: "name", error: "El nombre ya existe." });
      if (spec.expectedUuid !== "internal") {
        const disk = await inspectExternalStorage();
        if (!disk.uuid || disk.uuid !== spec.expectedUuid || disk.state !== "operativo" || !disk.path)
          return res
            .status(409)
            .json({ field: "expectedUuid", error: "Se necesita el disco registrado." });
        if ((await readdir(join(disk.path, "deployments"))).includes(spec.folder))
          return res.status(409).json({
            field: "folder",
            error: "La carpeta ya existe. Elige otra para proteger los datos.",
          });
      }
      if (
        spec.hostname &&
        ((await installedDomains()).some((d) => d.host === spec.hostname) ||
          ["private-server.lan", "private-server.home.arpa", "private-server.internal"].includes(
            spec.hostname,
          ))
      )
        return res.status(409).json({ field: "hostname", error: "Dominio ya en uso." });
      const policy = await saveProject(directory(spec.name), spec);
      const item: Deployment = {
        name: spec.name,
        created: new Date().toISOString(),
        operation: "install",
        status: "installing",
        durationMs: null,
        images: {},
        source: spec.source,
        native: { folder: spec.folder, uuid: spec.expectedUuid, port: policy.port },
      };
      void runOperation(
        item,
        async () => {
          await nativeAction(item.name, "install");
          if (spec.hostname && policy.port) {
            await reportEvent(item.name, "Comprobando HTTPS y la respuesta de la aplicación");
            await issueDomain(spec.hostname, item.name, policy.port);
            await auditDomain(spec.hostname, item.name, "Publicado al instalar");
          }
        },
        "running",
      );
      return res.status(202).json({ name: item.name, status: "installing" });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("El puerto HTTPS"))
        return res.status(409).json({ field: "name", error: error.message });
      return res.status(409).json({
        field: "expectedUuid",
        error: "Verifica el UUID y la aprobación administrativa de la revisión Compose.",
      });
    } finally {
      accepting = false;
    }
  });
  app.get("/deployments", async (_request, response) => {
    const names = (await readdir(state)).filter((name) => deploymentName.safeParse(name).success);
    const urls = await publicationLinks();
    const domains = await installedDomains();
    const entries = await Promise.all(
      names.map(async (name) => {
        try {
          const item = await load(name);
          if (item.native) {
            if (working.has(name)) return item;
            if (item.status === "installing") item.status = "interrupted";
            const disk = await inspectExternalStorage();
            const images: Record<string, string> = {};
            if (item.status !== "retired") {
              const output = await docker([
                "ps",
                "--all",
                "--filter",
                "label=com.docker.compose.project=ps-" + item.name,
                "--format",
                '{{.Label "com.docker.compose.service"}}\t{{.Image}}\t{{.Status}}',
              ]);
              const running = await docker([
                "ps",
                "--filter",
                "label=com.docker.compose.project=ps-" + item.name,
                "--quiet",
              ]);
              for (const line of output.trim().split("\n")) {
                const [key, image, status] = line.split("\t");
                if (key && image && status && serviceName.safeParse(key).success)
                  images[key] = image + " · " + status;
              }
              if (item.status === "running") {
                if (!running.trim()) item.status = "stopped";
                else {
                  const active = output
                    .trim()
                    .split("\n")
                    .map((line) => {
                      const [key, , status] = line.split("\t");
                      return key + " " + status;
                    });
                  const required = await expectedServices(directory(name)).catch(() => []);
                  for (const service of required) images[service] ??= "Ausente";
                  if (!servicesReady(required, active)) item.status = "degraded";
                }
              }
            }
            const host = domains.find((d) => d.project === item.name)?.host;
            return {
              ...item,
              applicationUrl: host
                ? "https://" + host + "/"
                : item.native.port
                  ? urls.get(item.native.port)
                  : undefined,
              images,
              storageBlocked:
                item.native.uuid !== "internal" &&
                (disk.uuid !== item.native.uuid || disk.state !== "operativo"),
            };
          }
          if (item.status === "installing" && !working.has(name)) item.status = "interrupted";
          if (item.status === "running" && !working.has(name) && !accepting) {
            try {
              const ids = await compose(name, ["ps", "--status", "running", "--quiet"]);
              const count = ids.trim().split(/\s+/).filter(Boolean).length;
              if (count === 0) item.status = "stopped";
              else if (count < Object.keys(item.images).length) item.status = "degraded";
            } catch {
              item.status = "interrupted";
            }
          }
          if (item.data && item.status !== "retired") {
            try {
              await ensureData(item.data);
            } catch {
              return {
                ...item,
                storageBlocked: true,
                status: item.status === "running" ? "degraded" : item.status,
              };
            }
          }
          return {
            ...item,
            applicationUrl:
              item.status === "running" && item.name === "portal-web"
                ? urls.get(Number(process.env.PRIVATE_SERVER_WEB_PORT))
                : undefined,
          };
        } catch {
          const known = await load(name).catch(() => undefined);
          return known ? { ...known, status: "degraded", storageBlocked: true } : null;
        }
      }),
    );
    response.json(entries.filter((item) => item !== null));
  });
  app.post("/deployments", async (request, response) => {
    const input = newDeployment.safeParse(request.body);
    if (!input.success) {
      const imageIssue = input.error.issues.some((issue) => issue.path.at(-1) === "image");
      response.status(400).json({
        error: imageIssue
          ? "Escribe una imagen Docker con etiqueta. Para una URL de GitHub, elige Repositorio GitHub."
          : "Revisa los nombres de despliegue y servicios, y la confirmación.",
      });
      return;
    }
    const value = input.data;
    if (value.runtime && value.services.some((row) => !Object.hasOwn(value.runtime ?? {}, row.name))) {
      response.status(400).json({ error: "Entorno de servicios incompleto." });
      return;
    }

    const runtimeSize = Buffer.byteLength(JSON.stringify(value.runtime ?? {}));
    if (runtimeSize > 12000) {
      response.status(400).json({ error: "El conjunto de variables es demasiado grande." });
      return;
    }
    if (
      value.services.some((s) => ["constructor", "prototype"].includes(s.name)) ||
      value.data?.volumes.some((v) => !value.services.some((s) => s.name === v.service))
    ) {
      response.status(400).json({ error: "Servicio no permitido." });
      return;
    }
    if (
      value.runtime &&
      (!value.source ||
        Object.keys(value.runtime).some((k) => !value.services.some((s) => s.name === k)))
    ) {
      response.status(400).json({ error: "Configuración sin servicio aprobado." });
      return;
    }
    if (
      (value.storage === "external") !== Boolean(value.data) ||
      (value.data &&
        (!value.source ||
          value.data.volumes.some((v) => {
            const image = value.services.find((s) => s.name === v.service)?.image;
            if (
              v.target !== "/data" &&
              (!value.runtime?.[v.service]?.POSTGRES_PASSWORD ||
                Object.keys(value.runtime[v.service] ?? {}).some(
                  (k) => !["POSTGRES_USER", "POSTGRES_DB", "POSTGRES_PASSWORD"].includes(k),
                ))
            )
              return true;
            return (
              !image ||
              (v.target === "/var/lib/postgresql"
                ? image !== "docker.io/library/postgres:18-alpine"
                : v.target === "/var/lib/postgresql/data"
                  ? !/^docker\.io\/library\/postgres:17[-.]/.test(image)
                  : !image.startsWith("docker.io/nginxinc/nginx-unprivileged:"))
            );
          })))
    ) {
      response.status(409).json({ error: storageError });
      return;
    }
    if (value.services.some(({ image }) => !imageAllowlist.has(image.split(":")[0] ?? ""))) {
      response.status(403).json({ error: "Imagen fuera de la lista de pruebas autorizada." });
      return;
    }
    if (value.data?.volumes.some((v) => !value.services.some((s) => s.name === v.service))) {
      response.status(400).json({ error: storageError });
      return;
    }
    if (
      value.services.some(
        (s) =>
          s.image.startsWith("docker.io/library/postgres:") &&
          !value.data?.volumes.some((v) => v.service === s.name && v.target !== "/data"),
      )
    ) {
      response.status(409).json({ error: storageError });
      return;
    }
    if (working.size || accepting) {
      response.status(409).json({ error: "Hay una operación en curso." });
      return;
    }
    accepting = true;
    try {
      if (value.replaceCommit) {
        const previous = await load(value.name).catch(() => undefined);
        if (
          !previous?.source ||
          !value.source ||
          previous.source.repository !== value.source.repository ||
          previous.source.file !== value.source.file ||
          previous.source.commit !== value.replaceCommit ||
          value.data ||
          previous.data ||
          !["running", "stopped"].includes(previous.status) ||
          !Object.keys(previous.images).length ||
          previous.source.commit === value.source.commit
        ) {
          response.status(409).json({
            error: "Revisa el proyecto, su estado y el cambio de revisión antes de reemplazarlo.",
          });
          return;
        }
        const ids = await compose(previous.name, ["ps", "--status", "running", "--quiet"]);
        const running = Boolean(ids.trim());
        const original = await installedRuntime(previous.name);
        const source = value.source;
        previous.operation = "revision";
        void runOperation(
          previous,
          async () => {
            const proposed = await pullImages(value.services);
            const start = [
              "up",
              "--detach",
              "--no-build",
              "--remove-orphans",
              "--pull",
              "never",
              "--wait",
              "--wait-timeout",
              "45",
            ];
            try {
              if (!running) await compose(previous.name, ["down", "--timeout", "8"]);
              await publish(
                previous.name,
                "compose.json",
                composeDocument(proposed, value.runtime, undefined, previous.name),
              );
              if (running) await compose(previous.name, start);
            } catch (cause) {
              await publish(
                previous.name,
                "compose.json",
                composeDocument(previous.images, original, undefined, previous.name),
              );
              if (running) await compose(previous.name, start);
              throw cause;
            }
            previous.sources = value.services;
            previous.source = source;
            previous.images = proposed;
          },
          running ? "running" : "stopped",
        );
        response.status(202).json({ status: "installing" });
        return;
      }
      if ((await readdir(state)).length >= 24) {
        response.status(409).json({ error: "Se alcanzó el límite de proyectos de prueba." });
        return;
      }
      if (
        await lstat(directory(value.name)).then(
          () => true,
          () => false,
        )
      ) {
        response.status(409).json({ error: "El nombre de despliegue ya existe." });
        return;
      }
      if (value.data)
        try {
          await ensureData(value.data, true);
        } catch {
          response.status(409).json({ error: storageError });
          return;
        }
      await mkdir(directory(value.name), { mode: 0o700 });

      const item: Deployment = {
        name: value.name,
        created: new Date().toISOString(),
        sources: value.services,
        source: value.source,
        data: value.data,
        status: "installing",
        images: {},
        operation: "install",
        durationMs: null,
      };
      await publish(item.name, "state.json", item);
      void runOperation(
        item,
        async () => {
          item.images = await pullImages(value.services);
          await publish(item.name, "state.json", item);
          await publish(
            item.name,
            "compose.json",
            composeDocument(item.images, value.runtime, item.data, item.name),
          );
          if (item.data) await ensureData(item.data);
          await compose(item.name, [
            "up",
            "--detach",
            "--pull",
            "never",
            "--wait",
            "--wait-timeout",
            "45",
          ]);
        },
        "running",
      );
      response
        .status(202)
        .json({ name: item.name, status: "installing", operation: "install", source: item.source });
    } finally {
      accepting = false;
    }
  });
  app.get("/deployments/:name/events", async (req, res) => {
    const name = deploymentName.safeParse(req.params.name);
    if (!name.success || !(await load(name.data).catch(() => undefined))) return res.sendStatus(404);
    const raw = await readFile(join(directory(name.data), "events.json"), "utf8").catch(() => "[]");
    return res.json(JSON.parse(raw));
  });
  app.post("/deployments/:name", async (request, response) => {
    const remove = z
      .strictObject({ operation: z.literal("delete"), confirmed: z.literal(true), name: deploymentName })
      .safeParse(request.body);
    if (remove.success && remove.data.name === request.params.name) {
      if (working.size || accepting)
        return response.status(409).json({ error: "Espera a que termine la operación." });
      accepting = true;
      try {
        const id = remove.data.name;
        const entry = await load(id);
        if (entry.status !== "retired")
          return response.status(409).json({ error: "Retira el despliegue primero." });
        if (entry.native) {
          await suspendDomains(id);
          await projectOperation(directory(id), "retire");
        }
        const projectName = entry.native ? "ps-" + id : project(id);
        if (
          (
            await docker(["ps", "-aq", "--filter", "label=com.docker.compose.project=" + projectName])
          ).trim()
        )
          return response.status(409).json({ error: "Hay contenedores pendientes." });
        await rename(directory(id), join(state, ".removed-" + randomUUID()));
        return response.status(200).json({ removed: id });
      } finally {
        accepting = false;
      }
    }
    const action = lifecycle.safeParse(request.body);
    const name = deploymentName.safeParse(request.params.name);
    if (!action.success || !name.success) {
      response.status(400).json({ error: "Operación no válida." });
      return;
    }
    if (working.size || accepting) {
      response.status(409).json({ error: "Hay una operación en curso." });
      return;
    }
    accepting = true;
    try {
      const item = await load(name.data).catch(() => undefined);
      if (item?.native) {
        const op = action.data.operation;
        if (op === "update" || (item.status === "retired" && op !== "start"))
          return response
            .status(409)
            .json({ error: "Analiza y confirma la revisión desde Actualizar." });
        const incomplete =
          ["failed", "interrupted"].includes(item.status) &&
          !(await readFile(join(directory(item.name), "persistent.json"), "utf8").catch(
            () => undefined,
          ));
        const resume =
          op === "start" &&
          ["install", "installing"].includes(item.operation) &&
          ["failed", "interrupted"].includes(item.status);
        const operation = op === "start" && (incomplete || resume) ? "install" : op;
        const wasUpdating =
          item.operation === "update" && ["interrupted", "failed", "installing"].includes(item.status);
        if (wasUpdating && op !== "start")
          return response
            .status(409)
            .json({ error: "Revisa primero el resultado de la actualización interrumpida." });

        item.operation = operation;
        void runOperation(
          item,
          async () => {
            if (op === "retire") await suspendDomains(item.name);
            if (
              op === "start" &&
              wasUpdating &&
              (await recoverUpgrade(directory(item.name), (m) => reportEvent(item.name, m)))
            )
              return;
            await nativeAction(item.name, operation);
          },
          op === "retire" ? "retired" : op === "stop" ? "stopped" : "running",
        );
        response.status(202).json({ status: "installing" });
        return;
      }
      if (!item || Object.keys(item.images).length === 0) {
        response.status(404).json({ error: "Despliegue sin revisión instalada." });
        return;
      }
      const operation = action.data.operation;
      if (
        ["start", "restart", "update"].includes(operation) &&
        item.sources?.some((s) => !imageAllowlist.has(s.image.split(":")[0] ?? ""))
      ) {
        response.status(403).json({ error: "Una imagen ha perdido la autorización de ejecución." });
        return;
      }
      if (item.status === "retired" && operation === "start") {
        if (!canRestoreImages(item.sources, item.images, imageAllowlist))
          return response
            .status(409)
            .json({ error: "No se puede verificar la procedencia de las imágenes retiradas." });
        for (const reference of Object.values(item.images)) {
          if (
            !(
              await docker(["image", "inspect", "--format", "{{.Id}}", reference]).catch(() => "")
            ).trim()
          )
            return response.status(409).json({
              error: "Falta una imagen instalada. Conserva los volúmenes y revisa la versión.",
            });
        }
      }
      if (item.status === "retired" && operation !== "start") {
        response.status(409).json({ error: "El despliegue fue retirado." });
        return;
      }
      if (operation === "update" && item.source) {
        response
          .status(409)
          .json({ error: "Analiza una nueva revisión del repositorio antes de actualizar." });
        return;
      }
      if (item.data && !["stop", "retire"].includes(operation)) {
        if (operation === "update") {
          response
            .status(409)
            .json({ error: "Los datos persistentes requieren una revisión de migración." });
          return;
        }
        try {
          await ensureData(item.data);
        } catch {
          response.status(409).json({ error: storageError });
          return;
        }
      }
      const runtime = ["stop", "retire"].includes(operation) ? {} : await installedRuntime(item.name);
      const sources = item.sources;
      if (
        operation === "update" &&
        (!sources?.length || sources.some(({ image }) => !imageAllowlist.has(image.split(":")[0] ?? "")))
      ) {
        response
          .status(409)
          .json({ error: "No consta una fuente aprobada para actualizar esta revisión." });
        return;
      }
      const currentIds =
        operation === "update" ? await compose(item.name, ["ps", "--status", "running", "--quiet"]) : "";
      const wasRunning = Boolean(currentIds.trim());
      item.operation = operation;
      const commands = {
        start: ["up", "--detach", "--pull", "never", "--wait", "--wait-timeout", "45"],
        stop: ["stop", "--timeout", "8"],
        restart: [
          "up",
          "--detach",
          "--force-recreate",
          "--no-build",
          "--pull",
          "never",
          "--wait",
          "--wait-timeout",
          "45",
        ],
        retire: ["down", "--timeout", "8"],
      };
      const resulting =
        operation === "retire"
          ? "retired"
          : operation === "stop" || (operation === "update" && !wasRunning)
            ? "stopped"
            : "running";
      void runOperation(
        item,
        async () => {
          if (operation !== "update") {
            if (["start", "restart"].includes(operation))
              await publish(
                item.name,
                "compose.json",
                composeDocument(item.images, runtime, item.data, item.name),
              );
            if (item.data && ["restart", "start"].includes(operation)) await ensureData(item.data);
            await compose(item.name, commands[operation]);
            return;
          }
          if (!sources) throw new Error("Missing image sources");
          const proposed = await pullImages(sources);
          const changed = Object.entries(proposed).some(
            ([name, reference]) => item.images[name] !== reference,
          );
          if (!changed) return;
          await publish(
            item.name,
            "compose.json",
            composeDocument(proposed, runtime, item.data, item.name),
          );
          if (wasRunning) {
            try {
              await compose(item.name, [
                "up",
                "--detach",
                "--pull",
                "never",
                "--wait",
                "--wait-timeout",
                "45",
              ]);
            } catch (error) {
              await publish(
                item.name,
                "compose.json",
                composeDocument(item.images, runtime, item.data, item.name),
              );
              await compose(item.name, [
                "up",
                "--detach",
                "--pull",
                "never",
                "--wait",
                "--wait-timeout",
                "45",
              ]);
              throw error;
            }
          }
          item.images = proposed;
        },
        resulting,
      );
      response.status(202).json({ status: "installing" });
    } finally {
      accepting = false;
    }
  });
  const errors: ErrorRequestHandler = (_error, _request, response, _next) => {
    response.status(500).json({ error: "El ejecutor no pudo completar la solicitud." });
  };
  app.use(errors);
  return app;
}

if (process.argv[1]?.endsWith("/deployments/runner.js")) {
  process.umask(0o077);
  accepting = true;
  const server = createRunner().listen(socket, () => {
    void restorePersistent()
      .catch(() => console.error("No se pudo revisar el estado de arranque."))
      .finally(() => {
        accepting = false;
      });
    void chmod(socket, 0o660).catch(() => server.close());
  });
  process.on("SIGTERM", () => server.close());
}
