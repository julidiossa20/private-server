import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import {
  chmod,
  chown,
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  statfs,
  symlink,
  writeFile,
} from "node:fs/promises";
import { get, request } from "node:http";
import { request as secureRequest } from "node:https";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { z } from "zod";
import {
  type Availability,
  activeMarker,
  checkManifest,
  createSteps,
  executorBlockers,
  type HistoryEntry,
  installSettingsFile,
  type Operation,
  type PackageOrigin,
  parseInstallSettings,
  platformRoot,
  type ReleaseInfo,
  type ReleaseManifest,
  releaseInfo,
  type StepId,
  type StepState,
  selectReleaseAssets,
  serverBuildArgs,
  serverBuildImage,
  stepLabels,
  summarizeComparison,
  type UpdateRequest,
  type UpdaterConfig,
  type UpdaterStatus,
  unsafeArchiveEntries,
  updateRequest,
  updaterConfig,
  updaterConfigFile,
  updaterRoot,
} from "./contract.js";

const exec = promisify(execFile);
const requestsDir = join(updaterRoot, "requests");
const workDir = join(updaterRoot, "work");
const backupsDir = join(updaterRoot, "backups");
const statusFile = join(updaterRoot, "status.json");
const historyFile = join(updaterRoot, "history.json");
const markerFile = join(updaterRoot, activeMarker);
const releasesDir = join(platformRoot, "releases");
const currentLink = join(platformRoot, "current");
const databaseFile = join(platformRoot, "testing/state/admin.sqlite");
const nginxConfig = "/etc/private-server/nginx.conf";
const configDir = "/etc/private-server";
const tlsCertificate = join(configDir, "tls/server.crt");
const unitsDir = "/etc/systemd/system";
const runtimeNode = join(platformRoot, "runtime/node");
const installLock = "/run/lock/private-server-install.lock";
const executorSocket = "/run/private-server-executor/control.sock";
const apiUnit = "private-server-api.service";
const executorUnit = "private-server-executor.service";
const nginxUnit = "private-server-nginx.service";
const platformUnits = [apiUnit, executorUnit, nginxUnit];
const githubHosts = new Set([
  "api.github.com",
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);
const systemEnv = { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LANG: "C.UTF-8" };
const dockerBinary = "/usr/bin/docker";
const sourceLimit = 256 * 1024 * 1024;
const serverBuildSpace = 400 * 1024 * 1024;
const serverBuildTimeout = 25 * 60_000;

class NotFound extends Error {}
type Backup = {
  previous: string;
  target: string;
  commit: string;
  from?: string;
  databaseVersion?: number;
  /** Configuration files rewritten by install.sh, relative to /etc/private-server. */
  configs?: { path: string; mode: number; uid: number; gid: number }[];
};

/** Files install.sh may rewrite; certificates and keys are never touched by it. */
async function configFiles() {
  const names = ["nginx.conf", "install.env", "platform.env"];
  for (const name of await readdir(join(configDir, "domains")).catch(() => []))
    if (/^[a-z0-9][a-z0-9.-]*\.conf$/.test(name)) names.push("domains/" + name);
  const files: NonNullable<Backup["configs"]> = [];
  for (const name of names) {
    const info = await lstat(join(configDir, name)).catch(() => undefined);
    if (info?.isFile())
      files.push({ path: name, mode: info.mode & 0o777, uid: info.uid, gid: info.gid });
  }
  return files;
}

async function restoreConfigs(backup: string, meta: Backup) {
  for (const item of meta.configs ?? []) {
    const target = join(configDir, item.path);
    const temp = join(dirname(target), "." + randomUUID());
    await copyFile(join(backup, "config", item.path), temp);
    await chown(temp, item.uid, item.gid);
    await chmod(temp, item.mode);
    await rename(temp, target);
  }
}

let owner = { uid: -1, gid: -1 };
let bootId = "";
let status: UpdaterStatus = { state: "idle", updatedAt: new Date().toISOString() };

const now = () => new Date().toISOString();
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const short = (commit?: string) => (commit ? commit.slice(0, 12) : "desconocida");
const message = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Error inesperado del actualizador.";

async function readJson(file: string) {
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}

async function writeShared(file: string, value: unknown) {
  const temp = join(dirname(file), "." + randomUUID() + ".tmp");
  await writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o640, flag: "wx" });
  await chown(temp, 0, owner.gid);
  await rename(temp, file);
}

async function save() {
  status.updatedAt = now();
  await writeShared(statusFile, status);
}

function log(line: string) {
  const entry = now() + " " + line;
  console.log(line);
  const op = status.operation;
  if (!op) return;
  op.log.push(entry);
  if (op.log.length > 300) op.log.splice(0, op.log.length - 300);
}

async function step(id: StepId, state: StepState, detail?: string) {
  const op = status.operation;
  if (!op) return;
  let item = op.steps.find((entry) => entry.id === id);
  if (!item) {
    item = { id, label: stepLabels[id], state: "pending" };
    op.steps.push(item);
  }
  item.state = state;
  item.at = now();
  if (detail !== undefined) item.detail = detail;
  log(item.label + " · " + state + (detail ? " · " + detail : ""));
  await save();
}

async function finish(result: NonNullable<Operation["result"]>, error?: string) {
  const op = status.operation;
  status.state = "idle";
  if (op) {
    op.result = result;
    op.finishedAt = now();
    if (error) op.error = error;
    for (const item of op.steps) if (item.state === "pending") item.state = "skipped";
  }
  await save();
  if (op?.action !== "update") return;
  const history = await readJson(historyFile).catch(() => []);
  const entry: HistoryEntry = {
    id: op.id,
    requestedBy: op.requestedBy,
    startedAt: op.startedAt,
    finishedAt: op.finishedAt ?? now(),
    from: op.from,
    to: op.to,
    result,
    error: op.error,
    recovery: op.recovery,
  };
  await writeShared(historyFile, [entry, ...(Array.isArray(history) ? history : [])].slice(0, 30));
}

async function loadConfig() {
  return updaterConfig.parse(await readJson(updaterConfigFile));
}

async function readToken(config: UpdaterConfig) {
  if (!config.tokenFile) return undefined;
  const info = await lstat(config.tokenFile);
  if (!info.isFile() || info.uid !== 0 || (info.mode & 0o077) !== 0)
    throw Error("El archivo del token debe pertenecer a root con permisos 0600.");
  const token = (await readFile(config.tokenFile, "utf8")).trim();
  if (!/^[A-Za-z0-9_]{20,255}$/.test(token)) throw Error("El token de GitHub no es válido.");
  return token;
}

async function installedRelease(): Promise<ReleaseInfo | undefined> {
  const parsed = releaseInfo.safeParse(
    await readJson(join(currentLink, "release.json")).catch(() => undefined),
  );
  return parsed.success ? parsed.data : undefined;
}

function github(token?: string) {
  const headers = (extra: Record<string, string> = {}) => ({
    Accept: "application/vnd.github+json",
    "User-Agent": "private-server-updater",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: "Bearer " + token } : {}),
    ...extra,
  });
  async function json(path: string) {
    const response = await fetch("https://api.github.com" + path, {
      headers: headers(),
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 404) throw new NotFound("GitHub no encontró " + path);
    if (response.status === 403 || response.status === 429)
      throw Error("GitHub limitó las consultas. Espera unos minutos o configura un token de lectura.");
    if (!response.ok) throw Error("GitHub respondió " + response.status + " en " + path);
    return (await response.json()) as unknown;
  }
  /**
   * Streams a GitHub download to `target`, following redirects only to GitHub hosts. With `exact`
   * the body must have exactly `limit` bytes; otherwise `limit` is only the maximum size.
   */
  async function download(start: string, target: string, limit: number, exact: boolean) {
    let url = start;
    for (let hop = 0; hop < 6; hop++) {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || !githubHosts.has(parsed.hostname))
        throw Error("La descarga redirigió a un origen no autorizado (" + parsed.hostname + ").");
      const response = await fetch(url, {
        headers:
          parsed.hostname === "api.github.com"
            ? headers({ Accept: "application/octet-stream" })
            : { "User-Agent": "private-server-updater", Accept: "application/octet-stream" },
        redirect: "manual",
        signal: AbortSignal.timeout(20 * 60_000),
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        url = new URL(location, url).href;
        continue;
      }
      if (response.status === 404) throw new NotFound("GitHub no encontró " + start);
      if (!response.ok || !response.body) throw Error("No se pudo descargar desde GitHub.");
      const hash = createHash("sha256");
      let received = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          received += chunk.length;
          if (received > limit) return done(Error("La descarga supera el tamaño permitido."));
          hash.update(chunk);
          done(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
        counter,
        createWriteStream(target, { mode: 0o600, flags: "wx" }),
      );
      if (exact && received !== limit) throw Error("La descarga quedó incompleta.");
      return { digest: hash.digest("hex"), size: received };
    }
    throw Error("Demasiadas redirecciones al descargar desde GitHub.");
  }
  async function asset(repository: string, id: number, target: string, size: number) {
    const url = "https://api.github.com/repos/" + repository + "/releases/assets/" + id;
    return (await download(url, target, size, true)).digest;
  }
  /** Source code of an exact commit as a .tar.gz archive generated by GitHub. */
  async function source(repository: string, commit: string, target: string) {
    const url = "https://api.github.com/repos/" + repository + "/tarball/" + commit;
    return (await download(url, target, sourceLimit, false)).size;
  }
  return { json, asset, source };
}

/** CI release of a commit, or undefined when CI has not published it. */
async function findRelease(api: ReturnType<typeof github>, repository: string, commit: string) {
  return api.json("/repos/" + repository + "/releases/tags/build-" + commit).catch((error) => {
    if (error instanceof NotFound) return undefined;
    throw error;
  });
}

function serverBuildAvailable(config: UpdaterConfig) {
  // Requiring CI provenance ("gh") rules out packages built on this machine.
  return config.build !== "ci" && config.attestation !== "gh" && existsSync(dockerBinary);
}

async function compare(api: ReturnType<typeof github>, repository: string, base: string, head: string) {
  return api.json("/repos/" + repository + "/compare/" + base + "..." + head);
}

async function resolveAvailability(config: UpdaterConfig, installed?: ReleaseInfo) {
  const api = github(await readToken(config));
  const branch = z
    .object({ commit: z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }) })
    .parse(
      await api.json("/repos/" + config.repository + "/branches/" + encodeURIComponent(config.branch)),
    );
  const head = branch.commit.sha;
  const available: Availability = {
    checkedAt: now(),
    branch: config.branch,
    headCommit: head,
    comparison: "unknown",
    totalChanges: 0,
    changes: [],
    packageReady: false,
  };
  if (installed?.commit === head) {
    available.comparison = "identical";
    available.commit = head;
    available.version = installed.version;
    available.message = "Private Server ya ejecuta la última revisión de " + config.branch + ".";
    return available;
  }
  if (installed?.commit)
    Object.assign(
      available,
      summarizeComparison(
        await compare(api, config.repository, installed.commit, head).catch(() => undefined),
      ),
    );
  const release = await findRelease(api, config.repository, head);
  const canMove = available.comparison === "ahead" || available.comparison === "unknown";
  if (!release) {
    if (serverBuildAvailable(config)) {
      Object.assign(available, { commit: head, origin: "server", packageReady: canMove });
      available.message = canMove
        ? "CI no ha publicado paquete para esta revisión: se compilará en este servidor desde el código de " +
          config.branch +
          " al actualizar."
        : "La rama configurada no continúa la revisión instalada. Revisa el repositorio antes de actualizar.";
      return available;
    }
    available.message =
      config.build === "ci" || config.attestation === "gh"
        ? "La revisión más reciente todavía no tiene paquete publicado por CI. Vuelve a buscar cuando termine el flujo de GitHub Actions."
        : "La revisión más reciente no tiene paquete de CI y este servidor no tiene Docker para compilarla.";
    return available;
  }
  const assets = selectReleaseAssets(release, head);
  const work = join(workDir, "check-" + randomUUID());
  await mkdir(work, { mode: 0o700 });
  try {
    const file = join(work, "release-manifest.json");
    if (assets.manifest.size > 64 * 1024) throw Error("El manifiesto es demasiado grande.");
    await api.asset(config.repository, assets.manifest.id, file, assets.manifest.size);
    const manifest = checkManifest(await readJson(file), config, head, assets.bundle);
    Object.assign(available, {
      commit: head,
      version: manifest.version,
      publishedAt: assets.publishedAt,
      artifact: manifest.artifact,
      origin: "ci",
      packageReady: canMove,
    });
    if (available.comparison === "behind" || available.comparison === "diverged")
      available.message =
        "La rama configurada no continúa la revisión instalada. Revisa el repositorio antes de actualizar.";
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  return available;
}

async function collectRequests() {
  const found: UpdateRequest[] = [];
  for (let attempt = 0; attempt < 15; attempt++) {
    let writing = false;
    for (const name of await readdir(requestsDir)) {
      const path = join(requestsDir, name);
      const info = await lstat(path).catch(() => undefined);
      if (!info) continue;
      if (name.startsWith(".") && info.isFile() && Date.now() - info.mtimeMs < 60_000) {
        writing = true;
        continue;
      }
      try {
        if (
          !info.isFile() ||
          info.uid !== owner.uid ||
          info.size > 4096 ||
          !/^[0-9a-f-]{36}\.json$/.test(name)
        )
          throw Error();
        const value = updateRequest.parse(await readJson(path));
        if (value.id + ".json" !== name) throw Error();
        found.push(value);
      } catch {
        console.error("Solicitud descartada: " + name);
      } finally {
        await rm(path, { recursive: true, force: true });
      }
    }
    if (!writing) break;
    await sleep(1000);
  }
  return found.sort((a, b) => a.at.localeCompare(b.at));
}

function http(path: string, socketPath?: string) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const call = (socketPath ? request : get)(
      socketPath
        ? { socketPath, path, method: "GET", timeout: 5000 }
        : { host: "127.0.0.1", port: 7400, path, timeout: 3000 },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
          if (body.length > 65536) response.destroy();
        });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
        response.on("error", reject);
      },
    );
    call.on("timeout", () => call.destroy(Error("Tiempo agotado.")));
    call.on("error", reject);
    call.end();
  });
}

async function executorOperations() {
  // The update may only continue when the executor positively confirms its state. Any other
  // answer (missing socket, refused connection, old executor, invalid body) blocks the update.
  let reply: { status: number; body: string };
  try {
    reply = await http("/operations/active", executorSocket);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw Error(
      code === "ENOENT" || code === "ECONNREFUSED"
        ? "El ejecutor no está en marcha y no se puede confirmar que no haya operaciones en curso. Arranca private-server-executor y vuelve a intentarlo."
        : "No se pudo consultar el ejecutor para comprobar operaciones en curso. Vuelve a intentarlo en unos minutos.",
    );
  }
  const operations = executorBlockers(reply.status, reply.body);
  return operations;
}

/**
 * Holds the installation lock from the preflight until the health check finishes, so a manual
 * `install.sh` cannot overlap the update. The holder runs in its own process group.
 */
async function holdInstallLock() {
  const child = spawn(
    "/usr/bin/flock",
    ["--nonblock", "--close", installLock, "/bin/sh", "-c", "echo held; exec /bin/sleep 2147483647"],
    { env: systemEnv, detached: true, stdio: ["ignore", "pipe", "ignore"] },
  );
  const held = await new Promise<boolean>((resolve) => {
    child.stdout?.once("data", () => resolve(true));
    child.once("exit", () => resolve(false));
    child.once("error", () => resolve(false));
  });
  const release = () => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGTERM");
    } catch {
      // Already finished.
    }
  };
  if (!held) {
    release();
    throw Error(
      "Hay una instalación manual de Private Server en curso. Espera a que termine y vuelve a intentarlo.",
    );
  }
  return release;
}

async function freeBytes(path: string) {
  const info = await statfs(path);
  return info.bavail * info.bsize;
}

async function ensureSpace(bytes: number) {
  const required = bytes * 6 + 512 * 1024 * 1024;
  for (const path of [updaterRoot, platformRoot]) {
    if ((await freeBytes(path)) < required)
      throw Error(
        "Espacio insuficiente en " +
          path +
          ": se necesitan " +
          Math.ceil(required / 1048576) +
          " MiB libres.",
      );
  }
}

async function databaseVersion() {
  if (!existsSync(databaseFile)) return undefined;
  const database = new DatabaseSync(databaseFile, { readOnly: true });
  try {
    const row = database.prepare("PRAGMA user_version").get();
    return typeof row?.user_version === "number" ? row.user_version : undefined;
  } finally {
    database.close();
  }
}

async function switchCurrent(target: string) {
  const temp = join(platformRoot, ".switch-" + randomUUID());
  await symlink(target, temp);
  await rename(temp, currentLink);
}

async function systemctl(...args: string[]) {
  await exec("/usr/bin/systemctl", args, { timeout: 180_000, env: systemEnv });
}

/** GET through nginx on the panel address, accepting only the installed (pinned) certificate. */
function panelRequest(address: string, host: string, path: string, fingerprint: string) {
  return new Promise<number>((resolve, reject) => {
    const call = secureRequest(
      {
        host: address,
        port: 443,
        path,
        servername: host,
        headers: { Host: host },
        // Identity is checked below against the certificate installed on this machine.
        rejectUnauthorized: false,
        timeout: 5000,
      },
      (response) => {
        const peer = (response.socket as import("node:tls").TLSSocket).getPeerCertificate();
        response.resume();
        if (peer?.fingerprint256 !== fingerprint) {
          reject(Error("certificate"));
          return;
        }
        resolve(response.statusCode ?? 0);
      },
    );
    call.on("timeout", () => call.destroy(Error("Tiempo agotado.")));
    call.on("error", reject);
    call.end();
  });
}

/**
 * End-to-end check of the panel: HTTPS on the LAN address, proxied API and web entry point.
 * When the LAN address is not present (cable or VPN-only profile) nobody can reach it either,
 * so the check is reported as skipped instead of rolling back a healthy update.
 */
async function checkPanel(): Promise<"ok" | "skipped"> {
  const settings = parseInstallSettings(await readFile(installSettingsFile, "utf8"));
  const local = Object.values(networkInterfaces())
    .flat()
    .some((item) => item?.address === settings.PRIVATE_SERVER_IP);
  if (!local) return "skipped";
  const fingerprint = new X509Certificate(await readFile(tlsCertificate)).fingerprint256;
  for (const path of ["/api/health", "/"]) {
    const code = await panelRequest(
      settings.PRIVATE_SERVER_IP,
      settings.PRIVATE_SERVER_HOST,
      path,
      fingerprint,
    );
    if (code !== 200) throw Error(path);
  }
  return "ok";
}

async function checkHealth(
  target: string,
  commit?: string,
): Promise<{ ok: true; reason: ""; panel: string } | { ok: false; reason: string }> {
  let reason = "La API no respondió al control de salud.";
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      if ((await readlink(currentLink)) !== target)
        return { ok: false, reason: "La versión activa no apunta a la revisión esperada." };
      for (const unit of platformUnits) {
        reason = "El servicio " + unit + " no está activo.";
        await systemctl("is-active", "--quiet", unit);
      }
      reason = "La API en marcha no usa la revisión instalada.";
      const pid = (
        await exec("/usr/bin/systemctl", ["show", "-p", "MainPID", "--value", apiUnit], {
          env: systemEnv,
        })
      ).stdout.trim();
      if ((await readlink("/proc/" + pid + "/cwd")) !== target) throw Error();
      reason = "La API no respondió al control de salud.";
      if ((await http("/api/health")).status !== 200) throw Error();
      if (commit) {
        reason = "La revisión activa no coincide con la solicitada.";
        const release = await installedRelease();
        if (release?.commit !== commit) throw Error();
      }
      reason = "El panel no respondió por HTTPS a través del proxy con su certificado instalado.";
      const panel = await checkPanel();
      return {
        ok: true,
        reason: "",
        panel:
          panel === "ok"
            ? "Panel comprobado por HTTPS."
            : "Panel por HTTPS no comprobado: la dirección de la red local no está activa en este equipo.",
      };
    } catch {
      await sleep(2000);
    }
  }
  return { ok: false, reason };
}

async function restoreDatabase(backup: string) {
  const copy = join(backup, "admin.sqlite");
  if (!existsSync(copy)) return false;
  await systemctl("stop", apiUnit);
  const temp = databaseFile + ".restore-" + randomUUID();
  await copyFile(copy, temp);
  const info = await lstat(dirname(databaseFile));
  await chown(temp, info.uid, info.gid);
  await chmod(temp, 0o600);
  await rm(databaseFile + "-wal", { force: true });
  await rm(databaseFile + "-shm", { force: true });
  await rename(temp, databaseFile);
  log("Base administrativa restaurada desde la copia previa a la actualización.");
  return true;
}

async function recover(op: Operation, backup: string, meta: Backup, cause: string) {
  status.state = "recovering";
  await step("recovery", "running", "Volviendo a " + short(meta.from));
  let databaseRestored = false;
  try {
    await switchCurrent(meta.previous);
    const saved = join(backup, "units");
    for (const name of await readdir(saved).catch(() => [])) {
      const temp = join(unitsDir, "." + name + "." + randomUUID());
      await copyFile(join(saved, name), temp);
      await chmod(temp, 0o644);
      await rename(temp, join(unitsDir, name));
    }
    if (meta.configs) await restoreConfigs(backup, meta);
    else if (existsSync(join(backup, "nginx.conf"))) {
      const temp = nginxConfig + "." + randomUUID();
      await copyFile(join(backup, "nginx.conf"), temp);
      await chmod(temp, 0o644);
      await rename(temp, nginxConfig);
    }
    await systemctl("daemon-reload");
    if (meta.databaseVersion !== undefined && (await databaseVersion()) !== meta.databaseVersion)
      databaseRestored = await restoreDatabase(backup);
    await systemctl("restart", apiUnit, executorUnit);
    await systemctl("reload-or-restart", nginxUnit);
    let health = await checkHealth(meta.previous, meta.from);
    if (!health.ok && !databaseRestored) {
      databaseRestored = await restoreDatabase(backup);
      if (databaseRestored) {
        await systemctl("start", apiUnit);
        health = await checkHealth(meta.previous, meta.from);
      }
    }
    if (!health.ok) throw Error(health.reason);
    op.recovery = {
      state: "done",
      databaseRestored,
      detail:
        "Se recuperó la revisión " +
        short(meta.from) +
        (databaseRestored
          ? " y la base administrativa previa."
          : " conservando la base administrativa actual."),
    };
    await step("recovery", "done", op.recovery.detail);
    await finish("recovered", cause);
  } catch (error) {
    op.recovery = {
      state: "failed",
      databaseRestored,
      detail:
        message(error) +
        " Consulta `journalctl -u private-server-updater` y la copia de " +
        backup +
        " para recuperar manualmente.",
    };
    await step("recovery", "failed", op.recovery.detail);
    await finish("recovery-failed", cause);
  }
}

function runInstaller(installer: string, args: string[], cwd: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("/bin/bash", [installer, ...args], {
      cwd,
      env: { ...systemEnv, PRIVATE_SERVER_INSTALL_LOCK_HELD: "1" },
    });
    const timer = setTimeout(() => child.kill("SIGTERM"), 25 * 60_000);
    const lines = (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n"))
        if (line.trim()) log("install.sh · " + line);
    };
    child.stdout.on("data", lines);
    child.stderr.on("data", lines);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(Error("El instalador terminó con código " + code + ". Revisa el registro."));
    });
  });
}

function runContainerBuild(args: string[], name: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(dockerBinary, args, { cwd: "/", env: systemEnv });
    const timer = setTimeout(() => {
      // Stopping the CLI does not stop the container, so remove it explicitly.
      execFile(dockerBinary, ["rm", "--force", name], { env: systemEnv }, () => undefined);
      child.kill("SIGTERM");
    }, serverBuildTimeout);
    const lines = (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n"))
        if (line.trim()) log("compilación · " + line.slice(0, 400));
    };
    child.stdout.on("data", lines);
    child.stderr.on("data", lines);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else
        reject(
          Error("La compilación en el servidor terminó con código " + code + ". Revisa el registro."),
        );
    });
  });
}

async function fileDigest(file: string) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

/**
 * Builds the platform bundle from the downloaded branch code inside a throwaway Node 24 container
 * and returns it with the same manifest CI would publish.
 */
async function buildOnServer(
  archive: string,
  work: string,
  config: UpdaterConfig,
  revision: string,
  id: string,
) {
  const listing = { maxBuffer: 64 * 1024 * 1024, env: systemEnv, timeout: 120_000 };
  const names = (await exec("/usr/bin/tar", ["--list", "--gzip", "--file", archive], listing)).stdout;
  const verbose = (
    await exec("/usr/bin/tar", ["--list", "--verbose", "--gzip", "--file", archive], listing)
  ).stdout;
  const unsafe = unsafeArchiveEntries(names.split("\n").filter(Boolean), verbose.split("\n"));
  if (unsafe.length) throw Error("El código descargado contiene entradas no permitidas: " + unsafe[0]);
  const source = join(work, "source");
  const output = join(work, "output");
  await mkdir(source, { mode: 0o700 });
  await mkdir(output, { mode: 0o700 });
  await exec(
    "/usr/bin/tar",
    [
      "--extract",
      "--gzip",
      "--no-same-owner",
      "--no-same-permissions",
      "--strip-components=1",
      "--file",
      archive,
      "--directory",
      source,
    ],
    listing,
  );
  const script = await lstat(join(source, "scripts/install/build-bundle.sh")).catch(() => undefined);
  if (!script?.isFile()) throw Error("La revisión no incluye scripts/install/build-bundle.sh.");
  const name = "private-server-build-" + id;
  await runContainerBuild(
    serverBuildArgs({
      name,
      source,
      output,
      repository: config.repository,
      branch: config.branch,
      commit: revision,
    }),
    name,
  );
  const bundleName = "private-server-" + revision + ".tar.gz";
  const bundle = join(output, bundleName);
  const info = await lstat(bundle).catch(() => undefined);
  if (!info?.isFile()) throw Error("La compilación no generó " + bundleName + ".");
  const manifestFile = join(output, "release-manifest.json");
  if ((await lstat(manifestFile)).size > 64 * 1024) throw Error("El manifiesto es demasiado grande.");
  const manifest = checkManifest(await readJson(manifestFile), config, revision, {
    name: bundleName,
    size: info.size,
  });
  // The sources are no longer needed; free their space before installing.
  await rm(source, { recursive: true, force: true });
  return { manifest, bundle, digest: await fileDigest(bundle) };
}

async function pruneDirectories(base: string, pattern: RegExp, keep: Set<string>, extra: number) {
  const entries: { path: string; mtime: number }[] = [];
  for (const name of await readdir(base).catch(() => [])) {
    if (!pattern.test(name)) continue;
    const path = join(base, name);
    const info = await lstat(path);
    if (info.isDirectory() && !info.isSymbolicLink() && !keep.has(path))
      entries.push({ path, mtime: info.mtimeMs });
  }
  entries.sort((a, b) => b.mtime - a.mtime);
  for (const entry of entries.slice(extra)) {
    await rm(entry.path, { recursive: true, force: true });
    log("Se retiró la copia antigua " + entry.path);
  }
}

async function runCheck() {
  status = { ...status, state: "checking", pid: process.pid, bootId };
  await save();
  try {
    status.available = await resolveAvailability(await loadConfig(), await installedRelease());
    status.lastCheck = { at: now(), ok: true };
  } catch (error) {
    status.lastCheck = { at: now(), ok: false, error: message(error) };
  }
  status.state = "idle";
  await save();
}

async function runUpdate(input: UpdateRequest) {
  const revision = input.revision ?? "";
  const op: Operation = {
    id: input.id,
    action: "update",
    requestedBy: input.requestedBy,
    startedAt: now(),
    steps: createSteps("update"),
    log: [],
  };
  status = { ...status, state: "updating", operation: op, pid: process.pid, bootId };
  log("Actualización solicitada por " + input.requestedBy + " hacia " + short(revision));
  await save();
  const work = join(workDir, input.id);
  const backup = join(backupsDir, input.id);
  let meta: Backup | undefined;
  let current: StepId = "resolve";
  let releaseLock: (() => void) | undefined;
  try {
    const config = await loadConfig();
    const api = github(await readToken(config));
    const installed = await installedRelease();
    op.from = installed?.commit;
    op.to = revision;
    await step("resolve", "running", config.repository + " · " + config.branch);
    const head = z
      .object({ commit: z.object({ sha: z.string() }) })
      .parse(
        await api.json("/repos/" + config.repository + "/branches/" + encodeURIComponent(config.branch)),
      ).commit.sha;
    if (head !== revision) {
      const state = summarizeComparison(
        await compare(api, config.repository, revision, head),
      ).comparison;
      if (state !== "ahead")
        throw Error("La revisión solicitada ya no pertenece a " + config.branch + ".");
    }
    if (installed?.commit) {
      const state = summarizeComparison(
        await compare(api, config.repository, installed.commit, revision),
      ).comparison;
      if (state === "identical") throw Error("Esta revisión ya está instalada.");
      if (state !== "ahead")
        throw Error("La revisión solicitada no continúa la instalada; no se permiten retrocesos.");
    }
    const release = await findRelease(api, config.repository, revision);
    if (!release && !serverBuildAvailable(config))
      throw Error(
        config.build === "ci" || config.attestation === "gh"
          ? "La revisión no tiene paquete publicado por CI."
          : "La revisión no tiene paquete de CI y este servidor no tiene Docker para compilarla.",
      );
    const assets = release ? selectReleaseAssets(release, revision) : undefined;
    const origin: PackageOrigin = assets ? "ci" : "server";
    await step(
      "resolve",
      "done",
      config.repository +
        " · " +
        config.branch +
        " · " +
        short(revision) +
        (assets ? " · paquete de CI" : " · sin paquete de CI, se compilará en el servidor"),
    );

    current = "download";
    await step("download", "running");
    await mkdir(work, { mode: 0o700 });
    let manifest: ReleaseManifest;
    let bundle: string;
    let digest: string;
    if (assets) {
      const manifestFile = join(work, "release-manifest.json");
      if (assets.manifest.size > 64 * 1024) throw Error("El manifiesto es demasiado grande.");
      await api.asset(config.repository, assets.manifest.id, manifestFile, assets.manifest.size);
      manifest = checkManifest(await readJson(manifestFile), config, revision, assets.bundle);
      await ensureSpace(manifest.artifact.size);
      bundle = join(work, manifest.artifact.name);
      digest = await api.asset(config.repository, assets.bundle.id, bundle, manifest.artifact.size);
      await step(
        "download",
        "done",
        manifest.artifact.name + " · " + (manifest.artifact.size / 1048576).toFixed(1) + " MiB",
      );
      await step("build", "skipped", "No hace falta: CI publicó el paquete.");
    } else {
      await ensureSpace(serverBuildSpace);
      const archive = join(work, "source.tar.gz");
      const size = await api.source(config.repository, revision, archive);
      await step(
        "download",
        "done",
        "Código de " +
          config.branch +
          " · " +
          short(revision) +
          " · " +
          (size / 1048576).toFixed(1) +
          " MiB",
      );
      current = "build";
      await step(
        "build",
        "running",
        "Contenedor temporal " + serverBuildImage + ": npm ci y compilación.",
      );
      ({ manifest, bundle, digest } = await buildOnServer(archive, work, config, revision, input.id));
      await rm(archive, { force: true });
      await step(
        "build",
        "done",
        manifest.artifact.name + " · " + (manifest.artifact.size / 1048576).toFixed(1) + " MiB",
      );
    }

    current = "verify";
    await step("verify", "running");
    if (digest !== manifest.artifact.sha256)
      throw Error("La huella SHA-256 del paquete no coincide con su manifiesto.");
    const listing = { maxBuffer: 64 * 1024 * 1024, env: systemEnv, timeout: 120_000 };
    const names = (await exec("/usr/bin/tar", ["--list", "--gzip", "--file", bundle], listing)).stdout;
    const verbose = (
      await exec("/usr/bin/tar", ["--list", "--verbose", "--gzip", "--file", bundle], listing)
    ).stdout;
    const unsafe = unsafeArchiveEntries(names.split("\n").filter(Boolean), verbose.split("\n"));
    if (unsafe.length) throw Error("El paquete contiene entradas no permitidas: " + unsafe[0]);
    const extracted = join(work, "extract");
    await mkdir(extracted, { mode: 0o700 });
    await exec(
      "/usr/bin/tar",
      [
        "--extract",
        "--gzip",
        "--no-same-owner",
        "--no-same-permissions",
        "--file",
        bundle,
        "--directory",
        extracted,
      ],
      listing,
    );
    const packaged = releaseInfo.parse(await readJson(join(extracted, "release.json")));
    if (
      packaged.commit !== revision ||
      packaged.source !== origin ||
      packaged.repository.toLowerCase() !== config.repository.toLowerCase()
    )
      throw Error("La identidad interna del paquete no coincide con su origen.");
    const installer = join(extracted, "scripts/install.sh");
    if (!(await lstat(installer)).isFile()) throw Error("El paquete no incluye el instalador.");
    if (manifest.node.split(".")[0] !== process.versions.node.split(".")[0])
      throw Error("El paquete requiere otra versión principal de Node.");
    let attestation = "";
    if (config.attestation === "gh" && origin === "ci") {
      await exec("/usr/bin/gh", ["attestation", "verify", bundle, "--repo", config.repository], {
        env: { ...systemEnv, HOME: work, GH_TOKEN: (await readToken(config)) ?? "" },
        timeout: 120_000,
      });
      attestation = " · atestación de procedencia verificada";
    }
    await step(
      "verify",
      "done",
      "SHA-256 " +
        digest.slice(0, 16) +
        (origin === "ci"
          ? "… · publicado por github-actions[bot]" + attestation
          : "… · compilado en este servidor desde " + config.repository + "@" + short(revision)),
    );

    current = "preflight";
    await step("preflight", "running");
    await ensureSpace(manifest.artifact.size);
    try {
      releaseLock = await holdInstallLock();
    } catch (error) {
      throw error instanceof Error && error.message.startsWith("Hay una")
        ? error
        : Error("No se pudo reservar el bloqueo de instalación: " + message(error));
    }
    await writeFile(markerFile, JSON.stringify({ pid: process.pid, bootId }), { mode: 0o644 });
    const busy = await executorOperations();
    if (busy.length)
      throw Error("Espera a que terminen las operaciones en curso: " + busy.join(", ") + ".");
    await step("preflight", "done", "Sin operaciones incompatibles y con espacio suficiente.");

    current = "backup";
    await step("backup", "running");
    await mkdir(join(backup, "units"), { recursive: true, mode: 0o700 });
    const previous = await readlink(currentLink);
    const version = await databaseVersion();
    if (version !== undefined) {
      const database = new DatabaseSync(databaseFile, { readOnly: true });
      try {
        database.exec("VACUUM INTO '" + join(backup, "admin.sqlite").replaceAll("'", "''") + "'");
      } finally {
        database.close();
      }
    }
    if (existsSync(nginxConfig)) await copyFile(nginxConfig, join(backup, "nginx.conf"));
    const configs = await configFiles();
    for (const item of configs) {
      await mkdir(dirname(join(backup, "config", item.path)), { recursive: true, mode: 0o700 });
      await copyFile(join(configDir, item.path), join(backup, "config", item.path));
    }
    for (const name of await readdir(unitsDir)) {
      if (!/^private-server-[a-z0-9@.-]+\.(service|path|timer)$/.test(name)) continue;
      const info = await lstat(join(unitsDir, name));
      if (info.isFile()) await copyFile(join(unitsDir, name), join(backup, "units", name));
    }
    meta = {
      previous,
      target: join(releasesDir, digest.slice(0, 24)),
      commit: revision,
      from: installed?.commit,
      databaseVersion: version,
      configs,
    };
    await writeFile(join(backup, "meta.json"), JSON.stringify(meta), { mode: 0o600 });
    await step(
      "backup",
      "done",
      "Revisión anterior " + previous + ", base administrativa y configuración protegidas.",
    );

    current = "install";
    await step("install", "running");
    const settings = parseInstallSettings(await readFile(installSettingsFile, "utf8"));
    await runInstaller(
      installer,
      [
        bundle,
        runtimeNode,
        "/etc/private-server/tls/server.crt",
        "/etc/private-server/tls/server.key",
        settings.PRIVATE_SERVER_HOST,
        settings.PRIVATE_SERVER_IP,
        settings.PRIVATE_SERVER_LAN,
        settings.PRIVATE_SERVER_VPN,
      ],
      work,
    );
    await step("install", "done");

    current = "health";
    await step("health", "running");
    const health = await checkHealth(meta.target, revision);
    if (!health.ok) throw Error(health.reason);
    await step(
      "health",
      "done",
      "API, ejecutor y proxy operativos con la revisión " + short(revision) + ". " + health.panel,
    );
    status.available = {
      ...(status.available ?? {
        branch: config.branch,
        headCommit: head,
        totalChanges: 0,
        changes: [],
      }),
      checkedAt: now(),
      commit: revision,
      comparison: head === revision ? "identical" : "ahead",
      packageReady: false,
      message: head === revision ? "Private Server ya ejecuta la última revisión." : undefined,
    };
    await finish("succeeded");
    try {
      await pruneDirectories(releasesDir, /^[a-f0-9]{24}$/, new Set([meta.target, meta.previous]), 1);
      await pruneDirectories(backupsDir, /^[0-9a-f-]{36}$/, new Set([backup]), 2);
    } catch (error) {
      // The update itself succeeded; a failed housekeeping step must never trigger a rollback.
      op.cleanupWarning =
        "La actualización terminó bien, pero no se pudieron retirar copias antiguas: " +
        message(error) +
        " Se reintentará en la próxima actualización.";
      log(op.cleanupWarning);
    }
    await save();
  } catch (error) {
    const reason = message(error);
    await step(current, "failed", reason);
    if (meta && (current === "install" || current === "health")) await recover(op, backup, meta, reason);
    else {
      await finish("failed", reason);
      if (!meta) await rm(backup, { recursive: true, force: true });
    }
  } finally {
    releaseLock?.();
    await rm(markerFile, { force: true });
    await rm(work, { recursive: true, force: true });
  }
}

/** A previous worker stopped (power loss, kill) in the middle of an update. */
async function reconcile() {
  await rm(markerFile, { force: true });
  const op = status.operation;
  if (status.state === "idle" || !op || op.finishedAt) {
    if (status.state !== "idle") {
      status.state = "idle";
      await save();
    }
    return;
  }
  status.pid = process.pid;
  status.bootId = bootId;
  log("Se reanuda la supervisión de una actualización interrumpida.");
  const backup = join(backupsDir, op.id);
  const meta = await readJson(join(backup, "meta.json")).catch(() => undefined);
  const installing = op.steps.some(
    (item) => ["install", "health", "recovery"].includes(item.id) && item.state !== "pending",
  );
  if (!meta || !installing)
    return finish("interrupted", "La actualización se interrumpió antes de instalar.");
  const saved = meta as Backup;
  const health = await checkHealth(saved.target, saved.commit);
  if (health.ok) {
    await step("health", "done", "La revisión nueva quedó operativa tras la interrupción.");
    return finish("succeeded");
  }
  return recover(op, backup, saved, "La actualización se interrumpió: " + health.reason);
}

async function main() {
  process.umask(0o027);
  bootId = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
  const id = async (flag: string) =>
    Number((await exec("/usr/bin/id", [flag, "private-server"], { env: systemEnv })).stdout.trim());
  owner = { uid: await id("-u"), gid: await id("-g") };
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  await mkdir(backupsDir, { recursive: true, mode: 0o700 });
  const saved = (await readJson(statusFile).catch(() => undefined)) as UpdaterStatus | undefined;
  if (saved && typeof saved === "object") status = saved;
  await reconcile();
  for (let round = 0; round < 5; round++) {
    const requests = await collectRequests();
    if (!requests.length) break;
    const update = requests.filter((item) => item.action === "update").at(-1);
    if (update) await runUpdate(update);
    else await runCheck();
  }
  for (const name of await readdir(workDir))
    await rm(join(workDir, name), { recursive: true, force: true });
}

if (process.argv[1]?.endsWith("/updates/worker.js")) {
  main().catch((error) => {
    console.error(message(error));
    process.exitCode = 1;
  });
}
