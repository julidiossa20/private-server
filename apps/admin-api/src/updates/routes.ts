import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { access, constants, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Express } from "express";
import { z } from "zod";
import { record } from "../database.js";
import {
  commitSha,
  type HistoryEntry,
  isRunning,
  platformRoot,
  releaseInfo,
  type UpdaterStatus,
  updaterConfig,
  updaterConfigFile,
  updaterRoot,
} from "./contract.js";

type Paths = { root: string; config: string; current: string };
const defaults: Paths = {
  root: updaterRoot,
  config: updaterConfigFile,
  current: join(platformRoot, "current"),
};

async function readJson(file: string) {
  return JSON.parse(await readFile(file, "utf8")) as unknown;
}

function processAlive(pid: number) {
  return existsSync("/proc/" + pid);
}

async function currentBoot() {
  return (await readFile("/proc/sys/kernel/random/boot_id", "utf8").catch(() => "")).trim();
}

export async function updateOverview(paths: Paths = defaults) {
  const requests = join(paths.root, "requests");
  const installed = releaseInfo.safeParse(
    await readJson(join(paths.current, "release.json")).catch(() => undefined),
  );
  const config = updaterConfig.safeParse(await readJson(paths.config).catch(() => undefined));
  const ready =
    config.success &&
    (await access(requests, constants.W_OK).then(
      () => true,
      () => false,
    ));
  const status = (await readJson(join(paths.root, "status.json")).catch(() => undefined)) as
    | UpdaterStatus
    | undefined;
  const running = isRunning(status, processAlive, await currentBoot());
  const history = await readJson(join(paths.root, "history.json")).catch(() => []);
  const pending = ready
    ? (await readdir(requests).catch(() => [])).some((name) => name.endsWith(".json"))
    : false;
  // A busy state left by a worker that is no longer alive is shown as interrupted, not running.
  const view = status
    ? {
        ...status,
        state: running ? status.state : "idle",
        interrupted: !running && status.state !== "idle",
      }
    : undefined;
  return {
    installed: installed.success ? installed.data : null,
    config: config.success ? { repository: config.data.repository, branch: config.data.branch } : null,
    ready,
    running,
    pending,
    status: view ?? null,
    history: (Array.isArray(history) ? history : []) as HistoryEntry[],
  };
}

async function enqueue(paths: Paths, value: Record<string, unknown>) {
  const requests = join(paths.root, "requests");
  const id = randomUUID();
  const temp = join(requests, "." + id + ".tmp");
  await writeFile(temp, JSON.stringify({ id, at: new Date().toISOString(), ...value }), {
    mode: 0o640,
    flag: "wx",
  });
  await rename(temp, join(requests, id + ".json"));
  return id;
}

export function registerUpdateRoutes(app: Express, database: DatabaseSync, paths: Paths = defaults) {
  app.get("/api/system/updates", async (_request, response) => {
    response.json(await updateOverview(paths));
  });

  app.post("/api/system/updates/check", async (_request, response) => {
    const overview = await updateOverview(paths);
    if (!overview.ready)
      return response
        .status(409)
        .json({ error: "El actualizador no está instalado. Sigue la guía de instalación inicial." });
    if (overview.running || overview.pending)
      return response.status(409).json({ error: "Ya hay una operación del actualizador en curso." });
    const username: string = response.locals.session.username;
    const id = await enqueue(paths, { action: "check", requestedBy: username });
    record(database, "Búsqueda de actualizaciones de Private Server", username);
    return response.status(202).json({ id });
  });

  app.post("/api/system/updates/apply", async (request, response) => {
    const input = z
      .strictObject({ revision: commitSha, confirmed: z.literal(true) })
      .safeParse(request.body);
    if (!input.success)
      return response.status(400).json({ error: "Confirma la revisión que quieres instalar." });
    const overview = await updateOverview(paths);
    if (!overview.ready)
      return response
        .status(409)
        .json({ error: "El actualizador no está instalado. Sigue la guía de instalación inicial." });
    if (overview.running || overview.pending)
      return response.status(409).json({ error: "Ya hay una operación del actualizador en curso." });
    const available = overview.status?.available;
    if (!available?.packageReady || available.commit !== input.data.revision)
      return response
        .status(409)
        .json({ error: "Busca actualizaciones de nuevo: la revisión disponible ha cambiado." });
    const username: string = response.locals.session.username;
    const id = await enqueue(paths, {
      action: "update",
      requestedBy: username,
      revision: input.data.revision,
    });
    record(
      database,
      "Actualización de Private Server solicitada · " + input.data.revision.slice(0, 12),
      username,
    );
    return response.status(202).json({ id });
  });
}
