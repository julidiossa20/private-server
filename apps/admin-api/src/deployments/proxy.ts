import { request } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Request, Response } from "express";
import { annotateCertificates } from "../certificates/diagnostics.js";
import { record } from "../database.js";
import { inspectInventory } from "./domain-health.js";

export async function transferSource(
  repository: string,
  commit: string,
  file: string,
  digest: string,
  uuid: string,
) {
  const slug = repository.slice("https://github.com/".length);
  const r = await fetch("https://codeload.github.com/" + slug + "/tar.gz/" + commit, {
    redirect: "error",
    signal: AbortSignal.timeout(90000),
  });
  if (!r.ok || !r.body) throw Error("No se pudo descargar la revisión.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of r.body) {
    size += part.length;
    if (size > 40 * 1024 * 1024) throw Error("El archivo comprimido supera los 40 MiB.");
    chunks.push(Buffer.from(part));
  }
  await new Promise<void>((resolve, reject) => {
    const call = request(
      {
        socketPath: "/run/private-server-executor/control.sock",
        path: "/projects/" + commit + "?" + new URLSearchParams({ repository, file, digest, uuid }),
        method: "POST",
        headers: { "Content-Type": "application/octet-stream", "Content-Length": size },
        timeout: 120000,
      },
      (res) => {
        res.resume();
        if (res.statusCode === 204) resolve();
        else reject(Error("Comprueba la firma de la revisión y el almacenamiento."));
      },
    );
    call.on("timeout", () => call.destroy(Error("Tiempo agotado.")));
    call.on("error", reject);
    call.end(Buffer.concat(chunks));
  });
}
export function runnerProxy(
  database: DatabaseSync,
  verifiedRepository = false,
  checkStorage = false,
  native = false,
  validate = false,
) {
  return (req: Request, response: Response) => {
    if (
      !verifiedRepository &&
      req.method === "POST" &&
      req.body &&
      (Object.hasOwn(req.body, "source") ||
        Object.hasOwn(req.body, "replaceCommit") ||
        Object.hasOwn(req.body, "runtime") ||
        Object.hasOwn(req.body, "data"))
    ) {
      response.status(400).json({ error: "Primero inspecciona el repositorio en el panel." });
      return;
    }
    const body = req.method === "POST" ? JSON.stringify(req.body ?? {}) : "";
    const call = request({
      socketPath: "/run/private-server-executor/control.sock",
      path: validate
        ? "/deployments/check/plan"
        : native
          ? "/deployments/compose"
          : checkStorage
            ? "/storage/check"
            : `/deployments${verifiedRepository || req.path === "/" ? "" : req.path}`,
      method: req.method,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
      timeout:
        req.path === "/domains/inventory"
          ? 20000
          : req.path === "/domains/publish"
            ? 415000
            : req.path === "/storage/docker" ||
                req.path === "/storage/retired" ||
                req.path === "/storage/residuals" ||
                req.path === "/imports/inspect"
              ? 130000
              : req.path === "/imports/mount" ||
                  req.path === "/imports/unmount" ||
                  req.path === "/storage/smart"
                ? 180000
                : [
                      "/storage/inventory",
                      "/storage/system",
                      "/storage/trash",
                      "/storage/archives",
                      "/recovery/attach",
                      "/recovery/inspect",
                      "/imports/disks",
                      "/imports/browse",
                      "/storage/policy",
                    ].includes(req.path)
                  ? 26000
                  : 5000,
    });
    call.on("response", (reply) => {
      const status = reply.statusCode ?? 502;
      if (req.method === "POST" && (req.path === "/imports/mount" || req.path === "/imports/unmount"))
        record(
          database,
          (req.path === "/imports/mount"
            ? "Disco montado para importar"
            : "Disco retirado de importación") +
            " · " +
            status,
          response.locals.session.username,
        );
      if (req.path === "/domains/publish")
        record(database, "Publicación HTTPS · " + status, response.locals.session.username);
      if (req.path === "/storage/archives" || req.path.startsWith("/recovery/"))
        record(
          database,
          (req.path === "/storage/archives"
            ? "Limpieza de descargas"
            : req.path === "/recovery/export"
              ? "Exportación cifrada"
              : req.path === "/recovery/attach"
                ? "Vinculación de despliegue"
                : "Inspección de recuperación") +
            " · " +
            status,
          response.locals.session.username,
        );
      if (req.path === "/storage/docker" && req.body?.action === "clean")
        record(
          database,
          "Limpieza de Docker · " +
            (Array.isArray(req.body?.items) ? req.body.items.length : 0) +
            " recursos" +
            (req.body?.includeRecovery ? " · incluye puntos de recuperación" : "") +
            (req.body?.volumeConfirmation ? " · incluye volúmenes" : "") +
            " · " +
            status,
          response.locals.session.username,
        );
      if (
        req.path === "/storage/trash" &&
        req.body?.action !== "status" &&
        req.body?.action !== "measure"
      )
        record(
          database,
          "Papelera · " +
            (req.body?.action === "purge"
              ? req.body?.force === true
                ? "eliminación definitiva (incluye datos de aplicación)"
                : "eliminación definitiva"
              : req.body?.action === "restore"
                ? "restaurar"
                : req.body?.action === "dismiss"
                  ? "cerrar resultado"
                  : req.body?.action === "trash"
                    ? "mover"
                    : "consultar") +
            " · " +
            status,
          response.locals.session.username,
        );
      if (
        (req.path === "/storage/retired" && req.body?.action === "purge") ||
        (req.path === "/storage/residuals" && req.body?.action === "clean")
      )
        record(
          database,
          (req.path === "/storage/retired"
            ? "Eliminación definitiva del proyecto " + String(req.body?.name ?? "")
            : "Limpieza de residuos del sistema") +
            " · " +
            status,
          response.locals.session.username,
        );
      // Plain inventory reads are not logged; only a changed warning threshold is an action.
      if (req.path === "/storage/inventory" && req.body?.threshold)
        record(
          database,
          "Umbral de aviso del disco · " + Number(req.body.threshold) + " % · " + status,
          response.locals.session.username,
        );
      if (req.path === "/storage/smart")
        record(database, "Lectura SMART de discos · " + status, response.locals.session.username);
      if (req.path === "/storage/policy" && req.method === "POST")
        record(
          database,
          "Política de retención · " +
            (req.body?.auto === true ? "automática" : "manual") +
            " · " +
            status,
          response.locals.session.username,
        );
      if (req.method === "POST" && status === 202) {
        record(database, "Operación de despliegue aceptada", response.locals.session.username);
      }
      if (checkStorage)
        record(
          database,
          status === 200 ? "Almacenamiento verificado" : "Escritura bloqueada",
          response.locals.session.username,
        );
      response.status(status).type("application/json");
      if (req.path === "/domains/inventory" && status === 200) {
        let body = "";
        reply.setEncoding("utf8");
        reply.on("data", (chunk) => {
          body += chunk;
          if (body.length > 4194304) reply.destroy();
        });
        reply.on("error", () => response.sendStatus(502));
        reply.once("end", () => {
          void inspectInventory(body)
            .then((result) => response.json(annotateCertificates(result)))
            .catch(() => response.sendStatus(502));
        });
        return;
      }
      reply.pipe(response);
    });
    call.on("timeout", () => call.destroy(new Error("timeout")));
    call.on("error", () => {
      if (!response.headersSent)
        response.status(503).json({ error: "El ejecutor de despliegues no está disponible." });
    });
    call.end(body);
  };
}
